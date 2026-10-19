-- The day close puts a refund on the day whose drawer gave it (review 5566191809 of #351, ADR-057).
-- #351 made the shift sheet own a cash refund by the shift whose drawer paid it out
-- (`refunds.shift_id`); 0058 still read every refund of the day's payments, whenever and from whichever
-- drawer it was given. So a payment of 1 Oct refunded in cash from 2 Oct's drawer was on 1 Oct's
-- `refund_total` and cash row, while 2 Oct's drawer is the one it left. This body is 0058's, unchanged
-- except for `_day_refunds` (now read after `_day_shifts`) and the per-method refund amounts that read
-- it. EDC and QRIS refunds (no shift) keep the day of their payment. The EDC terminal rows are 0058's:
-- a card refund never has a shift, so it is in `_day_refunds` exactly when its payment is.
-- This file owns the function from here on (tests/db-migrations.test.ts); a later change to the day
-- close is a new migration starting from this body. Same signature, so CREATE OR REPLACE keeps grants
-- and callers. Closings already written keep their numbers (the snapshot rows are immutable); a new
-- close of a day writes a new version under this rule.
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
       AND NOT coalesce((to_jsonb(orders) ->> 'is_test')::boolean, false);

  CREATE TEMP TABLE _day_payments ON COMMIT DROP AS
    SELECT p.* FROM payments p
     WHERE p.status = 'paid'
       AND (p.order_id IN (SELECT id FROM _day_orders)
            OR p.table_session_id IN (
              SELECT o.table_session_id FROM orders o
               WHERE o.store_id = p_store AND o.table_session_id IS NOT NULL
                 AND NOT coalesce((to_jsonb(o) ->> 'is_test')::boolean, false)
               GROUP BY o.table_session_id HAVING min(o.business_date) = p_business_date));

  CREATE TEMP TABLE _day_shifts ON COMMIT DROP AS
    SELECT * FROM cashier_shifts WHERE store_id = p_store AND business_date = p_business_date;

  -- 0071 (review 5566191809): a refund belongs to the day whose drawer gave it, as on the shift sheet.
  -- One no drawer gave (EDC, QRIS: shift_id null) stays with the day of its payment, as before. A cash
  -- refund (shift_id set) is the day of its shift, whatever day took the payment, provided the payment
  -- is one a day close counts: paid, for an order that counts (not pending_payment, expired, cancelled
  -- or a test order) or for a table's bill with a real order at this store. A refund on a cancelled
  -- order stays out, as its payment does, so paid_total and refund_total keep counting the same money.
  CREATE TEMP TABLE _day_refunds ON COMMIT DROP AS
    SELECT r.* FROM refunds r
     WHERE r.status = 'succeeded'
       AND ((r.shift_id IS NULL AND r.payment_id IN (SELECT id FROM _day_payments))
            OR (r.shift_id IN (SELECT id FROM _day_shifts)
                AND EXISTS (
                  SELECT 1 FROM payments p
                   WHERE p.id = r.payment_id AND p.status = 'paid'
                     AND (EXISTS (SELECT 1 FROM orders o
                                   WHERE o.id = p.order_id
                                     AND o.status NOT IN ('pending_payment','expired','cancelled')
                                     AND NOT coalesce((to_jsonb(o) ->> 'is_test')::boolean, false))
                          OR EXISTS (SELECT 1 FROM orders o
                                      WHERE o.table_session_id = p.table_session_id AND o.store_id = p_store
                                        AND NOT coalesce((to_jsonb(o) ->> 'is_test')::boolean, false))))));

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
    (SELECT count(*) FROM orders WHERE store_id = p_store AND business_date = p_business_date AND status = 'cancelled'
        AND NOT coalesce((to_jsonb(orders) ->> 'is_test')::boolean, false)),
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
    -- cash out and cash refunds (the same sum Counter shows for a live shift).
    (SELECT coalesce(sum(
        s.opening_cash
        + coalesce((SELECT sum(p.amount) FROM payments p
                      JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
                      JOIN payment_methods pm ON pm.code = mpm.payment_method_code
                     WHERE p.shift_id = s.id AND p.status = 'paid' AND pm.type = 'cash'), 0)
        + coalesce((SELECT sum(m.amount) FROM cash_movements m WHERE m.shift_id = s.id AND m.type = 'cash_in'), 0)
        - coalesce((SELECT sum(m.amount) FROM cash_movements m WHERE m.shift_id = s.id AND m.type = 'cash_out'), 0)
        -- and less the cash refunds paid out of the drawer (#158).
        - coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.shift_id = s.id AND r.status = 'succeeded'), 0)
      ), 0) FROM _day_shifts s WHERE s.status = 'open')
  RETURNING id INTO v_id;

  -- 0071: each method's refunds are the day's refunds on payments of that method, read from the refund
  -- and not only from the day's payments, so a later day's cash refund is on that day's cash row and
  -- the rows still add up to refund_total. A method with refunds and no payment that day gets a row
  -- with count and amount 0.
  INSERT INTO daily_closing_payments
  WITH taken AS (
    SELECT pm.code, pm.display_name, count(*) AS n, sum(p.amount) AS amount, sum(p.fee_amount) AS fee
      FROM _day_payments p
      JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
      JOIN payment_methods pm ON pm.code = mpm.payment_method_code
     GROUP BY pm.code, pm.display_name),
  given AS (
    SELECT pm.code, pm.display_name, sum(r.amount) AS amount
      FROM _day_refunds r
      JOIN payments p ON p.id = r.payment_id
      JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
      JOIN payment_methods pm ON pm.code = mpm.payment_method_code
     GROUP BY pm.code, pm.display_name)
  SELECT v_id, coalesce(t.code, g.code), coalesce(t.display_name, g.display_name),
         coalesce(t.n, 0), coalesce(t.amount, 0), coalesce(t.fee, 0), coalesce(g.amount, 0)
    FROM taken t FULL JOIN given g ON g.code = t.code;

  -- 0050 (#208): card payments on standalone EDC machines, per terminal. Run only once 0050's tables
  -- exist; EXECUTE so the statement is planned then and not before.
  IF to_regclass('daily_closing_edc_terminals') IS NOT NULL THEN
    EXECUTE $edc$
      INSERT INTO daily_closing_edc_terminals
      SELECT $1, t.id, t.bank, t.name, count(*), sum(p.amount),
             coalesce(sum((SELECT sum(r.amount) FROM _day_refunds r WHERE r.payment_id = p.id)), 0)
        FROM _day_payments p
        JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
        JOIN payment_methods pm ON pm.code = mpm.payment_method_code
        LEFT JOIN store_edc_terminals t ON t.id = p.edc_terminal_id
       WHERE pm.type = 'card_present' AND p.integration_id IS NULL
       GROUP BY t.id, t.bank, t.name$edc$ USING v_id;
  END IF;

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
