-- Test orders (#159, ADR-058). The owner tries the guest page with a test pass from Studio; the
-- order it places is a real row (Counter shows it, marked UJI) that every consumer leaves out: reports,
-- the day close, shift totals, CRM and points, stock and the POS push. It never takes a payment, its
-- marker cannot be changed after insert, and it is deleted when its time is up.

ALTER TABLE orders
  ADD COLUMN is_test boolean NOT NULL DEFAULT false,
  ADD COLUMN test_expires_at timestamptz,
  ADD CONSTRAINT orders_test_expiry CHECK (is_test = (test_expires_at IS NOT NULL));

CREATE INDEX orders_test_expiry_idx ON orders (test_expires_at) WHERE is_test;

-- A pass is what makes a guest order a test order: created by staff in Studio for one store, valid
-- for a day. Only its hash is kept; the token itself travels once, in the link Studio opens.
CREATE TABLE test_order_passes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  store_id    uuid NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  created_by  uuid REFERENCES memberships(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id) ON DELETE CASCADE,
  CHECK (expires_at > created_at)
);
CREATE INDEX test_order_passes_merchant ON test_order_passes (merchant_id, expires_at);

-- A real order never becomes a test order (that would hide a sale), and a test order never becomes real.
CREATE FUNCTION orders_keep_test_marker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_test IS DISTINCT FROM OLD.is_test THEN
    RAISE EXCEPTION 'orders.is_test cannot change after insert' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_keep_test_marker BEFORE UPDATE OF is_test ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_keep_test_marker();

-- No money moves on a test order: a payment for one is refused here too, whatever the code above does.
CREATE FUNCTION payments_refuse_test_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.order_id IS NOT NULL AND EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND is_test) THEN
    RAISE EXCEPTION 'order % is a test order and takes no payment', NEW.order_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payments_refuse_test_order BEFORE INSERT OR UPDATE OF order_id ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_refuse_test_order();

-- CRM hears nothing about a test order, so it earns no points and makes no member.
CREATE OR REPLACE FUNCTION crm_enqueue_order_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_order uuid; v_merchant uuid;
BEGIN
  IF TG_TABLE_NAME = 'refunds' THEN
    v_order := NEW.order_id;
    IF v_order IS NULL THEN RETURN NEW; END IF;
    SELECT merchant_id INTO v_merchant FROM orders WHERE id = v_order AND NOT is_test;
    IF v_merchant IS NULL THEN RETURN NEW; END IF;
  ELSE
    IF NEW.is_test THEN RETURN NEW; END IF;
    v_order := NEW.id;
    v_merchant := NEW.merchant_id;
  END IF;
  INSERT INTO event_outbox (merchant_id, payload)
  VALUES (v_merchant, jsonb_build_object('type', 'order.changed', 'order_id', v_order));
  RETURN NEW;
END $$;

-- The day close counts real orders only. Same body as 0021 with `NOT is_test` on the three order reads.
CREATE OR REPLACE FUNCTION close_business_day(
  p_store uuid, p_business_date date, p_closed_by uuid, p_closed_via text,
  p_device uuid DEFAULT NULL, p_note text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_merchant uuid; v_prev daily_closings%ROWTYPE; v_id uuid;
BEGIN
  SELECT merchant_id INTO v_merchant FROM stores WHERE id = p_store;
  IF v_merchant IS NULL THEN RAISE EXCEPTION 'store % not found', p_store; END IF;

  -- One close at a time per store and day.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_store::text || p_business_date::text, 0));
  SELECT * INTO v_prev FROM daily_closings
   WHERE store_id = p_store AND business_date = p_business_date ORDER BY version DESC LIMIT 1;

  CREATE TEMP TABLE _day_orders ON COMMIT DROP AS
    SELECT * FROM orders
     WHERE store_id = p_store AND business_date = p_business_date
       AND status NOT IN ('pending_payment','expired','cancelled')
       AND NOT is_test;

  CREATE TEMP TABLE _day_payments ON COMMIT DROP AS
    SELECT p.* FROM payments p
     WHERE p.status = 'paid'
       AND (p.order_id IN (SELECT id FROM _day_orders)
            OR p.table_session_id IN (
              SELECT o.table_session_id FROM orders o
               WHERE o.store_id = p_store AND o.table_session_id IS NOT NULL AND NOT o.is_test
               GROUP BY o.table_session_id HAVING min(o.business_date) = p_business_date));

  CREATE TEMP TABLE _day_refunds ON COMMIT DROP AS
    SELECT r.* FROM refunds r
     WHERE r.status = 'succeeded' AND r.payment_id IN (SELECT id FROM _day_payments);

  CREATE TEMP TABLE _day_shifts ON COMMIT DROP AS
    SELECT * FROM cashier_shifts WHERE store_id = p_store AND business_date = p_business_date;

  -- Every order row mapped to its top-level item.
  CREATE TEMP TABLE _day_items ON COMMIT DROP AS
    WITH RECURSIVE tree AS (
      SELECT oi.id, oi.id AS root_id, oi.voided_at, oi.line_total
        FROM order_items oi WHERE oi.order_id IN (SELECT id FROM _day_orders) AND oi.depth = 0
      UNION ALL
      SELECT c.id, t.root_id, coalesce(c.voided_at, t.voided_at), c.line_total
        FROM order_items c JOIN tree t ON c.parent_order_item_id = t.id
    ) SELECT * FROM tree;

  INSERT INTO daily_closings (
    merchant_id, store_id, business_date, version, supersedes_id, closed_by, closed_via, device_id, note,
    order_count, cancelled_order_count, guest_count, gross_sales, discount_total, charge_total,
    rounding_total, net_sales, paid_total, refund_count, refund_total, void_item_count, void_amount,
    shift_count, open_shift_count, cash_expected, cash_counted, open_shift_cash_expected)
  SELECT v_merchant, p_store, p_business_date, coalesce(v_prev.version, 0) + 1, v_prev.id,
    p_closed_by, p_closed_via, p_device, p_note,
    (SELECT count(*) FROM _day_orders),
    (SELECT count(*) FROM orders WHERE store_id = p_store AND business_date = p_business_date AND status = 'cancelled' AND NOT is_test),
    (SELECT coalesce(sum(guest_count), 0) FROM _day_orders),
    (SELECT coalesce(sum(subtotal), 0) FROM _day_orders),
    (SELECT coalesce(sum(discount_total), 0) FROM _day_orders),
    (SELECT coalesce(sum(charge_total), 0) FROM _day_orders),
    (SELECT coalesce(sum(rounding_amount), 0) FROM _day_orders),
    (SELECT coalesce(sum(grand_total), 0) FROM _day_orders),
    (SELECT coalesce(sum(amount), 0) FROM _day_payments),
    (SELECT count(*) FROM _day_refunds),
    (SELECT coalesce(sum(amount), 0) FROM _day_refunds),
    -- One per voided subtree: a voided item, or a voided customization whose item was kept.
    (SELECT count(*) FROM _day_items i JOIN order_items oi ON oi.id = i.id
      WHERE i.voided_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM _day_items p WHERE p.id = oi.parent_order_item_id AND p.voided_at IS NOT NULL)),
    (SELECT coalesce(sum(line_total), 0) FROM _day_items WHERE voided_at IS NOT NULL),
    (SELECT count(*) FROM _day_shifts),
    (SELECT count(*) FROM _day_shifts WHERE status = 'open'),
    (SELECT coalesce(sum(expected_cash), 0) FROM _day_shifts WHERE status = 'closed'),
    (SELECT coalesce(sum(counted_cash), 0) FROM _day_shifts WHERE status = 'closed'),
    -- What should be in the drawers of shifts still open: opening cash, cash payments, cash in, less
    -- cash out (the same sum Counter shows for a live shift).
    (SELECT coalesce(sum(
        s.opening_cash
        + coalesce((SELECT sum(p.amount) FROM payments p
                      JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
                      JOIN payment_methods pm ON pm.code = mpm.payment_method_code
                     WHERE p.shift_id = s.id AND p.status = 'paid' AND pm.type = 'cash'), 0)
        + coalesce((SELECT sum(m.amount) FROM cash_movements m WHERE m.shift_id = s.id AND m.type = 'cash_in'), 0)
        - coalesce((SELECT sum(m.amount) FROM cash_movements m WHERE m.shift_id = s.id AND m.type = 'cash_out'), 0)
      ), 0) FROM _day_shifts s WHERE s.status = 'open')
  RETURNING id INTO v_id;

  INSERT INTO daily_closing_payments
  SELECT v_id, pm.code, pm.display_name, count(*), sum(p.amount), sum(p.fee_amount),
         coalesce(sum((SELECT sum(r.amount) FROM _day_refunds r WHERE r.payment_id = p.id)), 0)
    FROM _day_payments p
    JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
    JOIN payment_methods pm ON pm.code = mpm.payment_method_code
   GROUP BY pm.code, pm.display_name;

  INSERT INTO daily_closing_channels
  SELECT v_id, channel, source, count(*), sum(grand_total) FROM _day_orders GROUP BY channel, source;

  INSERT INTO daily_closing_cashiers
  SELECT v_id, m.id, u.full_name,
    (SELECT count(*) FROM _day_shifts s WHERE s.opened_by = m.id),
    (SELECT count(*) FROM _day_orders o WHERE o.created_by = m.id),
    (SELECT coalesce(sum(grand_total), 0) FROM _day_orders o WHERE o.created_by = m.id),
    (SELECT coalesce(sum(amount), 0) FROM _day_payments p WHERE p.received_by = m.id),
    (SELECT coalesce(sum(expected_cash), 0) FROM _day_shifts s WHERE s.opened_by = m.id AND s.status = 'closed'),
    (SELECT coalesce(sum(counted_cash), 0) FROM _day_shifts s WHERE s.opened_by = m.id AND s.status = 'closed')
    FROM memberships m JOIN users u ON u.id = m.user_id
   WHERE m.id IN (SELECT opened_by FROM _day_shifts
                  UNION SELECT created_by FROM _day_orders WHERE created_by IS NOT NULL
                  UNION SELECT received_by FROM _day_payments WHERE received_by IS NOT NULL);

  INSERT INTO daily_closing_dishes
  SELECT v_id, oi.dish_id, min(oi.name_snapshot), sum(oi.qty),
         sum((SELECT sum(t.line_total) FROM _day_items t WHERE t.root_id = oi.id AND t.voided_at IS NULL))
    FROM order_items oi JOIN _day_items i ON i.id = oi.id
   WHERE oi.depth = 0 AND i.voided_at IS NULL
   GROUP BY oi.dish_id;

  DROP TABLE _day_orders, _day_payments, _day_refunds, _day_shifts, _day_items;
  RETURN v_id;
END $$;
