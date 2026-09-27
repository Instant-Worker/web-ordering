-- CRM review fixes.
--
-- 1. crm_segment_members carries merchant_id, and its keys point at the segment and the customer of
--    that same merchant, like every other CRM table. A snapshot row can no longer put another
--    merchant's customer in a segment.
-- 2. An index for "customers who ordered at one of these stores", which is how CRM limits staff who
--    manage only some stores (ADR-019).

ALTER TABLE crm_segment_members ADD COLUMN merchant_id uuid;

UPDATE crm_segment_members m
SET merchant_id = s.merchant_id
FROM crm_segments s
WHERE s.id = m.segment_id;

-- Snapshot rows are rebuilt on every refresh, so a row whose customer belongs to another merchant
-- is dropped rather than repaired.
DELETE FROM crm_segment_members m
USING crm_customers c
WHERE c.id = m.customer_id
  AND c.merchant_id <> m.merchant_id;

-- The segment list shows member_count straight from the column, so recount what is left.
UPDATE crm_segments s
SET member_count = (SELECT count(*) FROM crm_segment_members m WHERE m.segment_id = s.id)
WHERE member_count <> (SELECT count(*) FROM crm_segment_members m WHERE m.segment_id = s.id);

ALTER TABLE crm_segment_members ALTER COLUMN merchant_id SET NOT NULL;

-- crm_segments and crm_customers already have UNIQUE (merchant_id, id) from 0020.
ALTER TABLE crm_segment_members DROP CONSTRAINT crm_segment_members_segment_id_fkey;
ALTER TABLE crm_segment_members DROP CONSTRAINT crm_segment_members_customer_id_fkey;
ALTER TABLE crm_segment_members
  ADD CONSTRAINT crm_segment_members_segment_fkey
    FOREIGN KEY (merchant_id, segment_id) REFERENCES crm_segments(merchant_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT crm_segment_members_customer_fkey
    FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id);

CREATE INDEX crm_segment_members_customer ON crm_segment_members (merchant_id, customer_id);

CREATE INDEX crm_orders_store_customer ON crm_orders (merchant_id, store_id, customer_id) WHERE customer_id IS NOT NULL;


-- Day close review follow-ups (PR #14).
-- A day closed while shifts are still open now records the cash those drawers should hold, apart
-- from the closed shifts' expected and counted cash, so the difference stays about counted drawers.
-- The void count now counts every voided subtree, matching the void amount.
ALTER TABLE daily_closings ADD COLUMN open_shift_cash_expected bigint NOT NULL DEFAULT 0;
CREATE OR REPLACE VIEW latest_daily_closings AS
SELECT dc.* FROM daily_closings dc
WHERE NOT EXISTS (SELECT 1 FROM daily_closings n WHERE n.supersedes_id = dc.id);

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
       AND status NOT IN ('pending_payment','expired','cancelled');

  CREATE TEMP TABLE _day_payments ON COMMIT DROP AS
    SELECT p.* FROM payments p
     WHERE p.status = 'paid'
       AND (p.order_id IN (SELECT id FROM _day_orders)
            OR p.table_session_id IN (
              SELECT o.table_session_id FROM orders o
               WHERE o.store_id = p_store AND o.table_session_id IS NOT NULL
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
    (SELECT count(*) FROM orders WHERE store_id = p_store AND business_date = p_business_date AND status = 'cancelled'),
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

-- Printer names review follow-up (PR #36). A kitchen ticket names its station by the printer's name,
-- so two active printers in one store may not share a name. Existing duplicates keep the trimmed
-- name plus the lowest number that is still free in that store ("Dapur", "dapur", "Dapur 2" become
-- "Dapur", "dapur 3", "Dapur 2"), checked against the names as they are at that moment.
DO $$
DECLARE
  r record;
  k int;
  candidate text;
BEGIN
  FOR r IN
    SELECT d.id, d.store_id, btrim(d.name) AS base
    FROM (
      SELECT id, store_id, name, row_number() OVER (PARTITION BY store_id, lower(btrim(name)) ORDER BY id) AS n
      FROM printers WHERE is_active
    ) d
    WHERE d.n > 1
    ORDER BY d.store_id, d.id
  LOOP
    k := 2;
    LOOP
      candidate := r.base || ' ' || k;
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM printers
        WHERE store_id = r.store_id AND is_active AND id <> r.id AND lower(btrim(name)) = lower(candidate)
      );
      k := k + 1;
    END LOOP;
    UPDATE printers SET name = candidate WHERE id = r.id;
  END LOOP;
END $$;
CREATE UNIQUE INDEX printers_active_name_uq ON printers (store_id, lower(btrim(name))) WHERE is_active;

-- Counter API review follow-ups (PR #21)
--
-- An order is priced again after a void or a discount. It now reprices from what it was sold with,
-- never from the live config, so editing a charge rule, the store's total rounding or a dish's tax
-- category later does not change an old order:
-- 1. order_charges keeps the rule's code, fixed amount, tax-category exemptions and rounding.
-- 2. orders keeps the total rounding mode it was priced with.
-- 3. order_items keeps the dish's tax category at the time of sale.
-- Existing rows take today's values, the best record there is of what they were sold with.

ALTER TABLE order_charges
  ADD COLUMN code text,
  ADD COLUMN fixed_amount bigint,
  ADD COLUMN exempt_tax_category_ids uuid[],
  ADD COLUMN rounding text;

UPDATE order_charges c
SET code = coalesce(r.code, c.name),
    fixed_amount = CASE WHEN c.rate IS NULL THEN coalesce(r.fixed_amount, c.amount) END,
    exempt_tax_category_ids = r.exempt_tax_category_ids,
    rounding = coalesce(r.rounding, 'round')
FROM (SELECT oc.id, cr.code, cr.fixed_amount, cr.exempt_tax_category_ids, cr.rounding
        FROM order_charges oc
        LEFT JOIN charge_rules cr ON cr.id = oc.charge_rule_id) r
WHERE r.id = c.id;

ALTER TABLE order_charges
  ALTER COLUMN code SET NOT NULL,
  ALTER COLUMN rounding SET NOT NULL,
  ADD CONSTRAINT order_charges_rounding_check CHECK (rounding IN ('round','floor','ceil')),
  ADD CONSTRAINT order_charges_amount_kind CHECK ((rate IS NULL) <> (fixed_amount IS NULL));

ALTER TABLE orders
  ADD COLUMN rounding_mode text CHECK (rounding_mode IN ('none','nearest_100','down_100','up_100'));

UPDATE orders o
SET rounding_mode = coalesce(
  (SELECT mode FROM merchant_rounding r WHERE r.merchant_id = o.merchant_id AND r.store_id = o.store_id LIMIT 1),
  (SELECT mode FROM merchant_rounding r WHERE r.merchant_id = o.merchant_id AND r.store_id IS NULL LIMIT 1),
  'none'
);

ALTER TABLE order_items ADD COLUMN tax_category_id_snapshot uuid;

UPDATE order_items oi
SET tax_category_id_snapshot = d.tax_category_id
FROM dishes d
WHERE d.id = oi.dish_id;

-- The version still serving traffic during a rolling update (and after a rollback) inserts orders,
-- order_charges and order_items without these columns (ADR-031). These triggers fill a missing value
-- on insert the same way the backfill above does, so those inserts keep working and every row has
-- its snapshot. Rows written by this version already carry them, so the triggers do not fire.
CREATE FUNCTION order_charges_fill_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cr record;
BEGIN
  SELECT code, fixed_amount, exempt_tax_category_ids, rounding INTO cr
  FROM charge_rules WHERE id = NEW.charge_rule_id;
  NEW.code := coalesce(NEW.code, cr.code, NEW.name);
  IF NEW.rate IS NULL AND NEW.fixed_amount IS NULL THEN
    NEW.fixed_amount := coalesce(cr.fixed_amount, NEW.amount);
  END IF;
  NEW.exempt_tax_category_ids := coalesce(NEW.exempt_tax_category_ids, cr.exempt_tax_category_ids);
  NEW.rounding := coalesce(NEW.rounding, cr.rounding, 'round');
  RETURN NEW;
END $$;

CREATE TRIGGER order_charges_fill_snapshot BEFORE INSERT ON order_charges
  FOR EACH ROW WHEN (NEW.code IS NULL OR NEW.rounding IS NULL OR (NEW.rate IS NULL AND NEW.fixed_amount IS NULL))
  EXECUTE FUNCTION order_charges_fill_snapshot();

CREATE FUNCTION orders_fill_rounding_mode() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.rounding_mode := coalesce(
    (SELECT mode FROM merchant_rounding r WHERE r.merchant_id = NEW.merchant_id AND r.store_id = NEW.store_id LIMIT 1),
    (SELECT mode FROM merchant_rounding r WHERE r.merchant_id = NEW.merchant_id AND r.store_id IS NULL LIMIT 1),
    'none'
  );
  RETURN NEW;
END $$;

CREATE TRIGGER orders_fill_rounding_mode BEFORE INSERT ON orders
  FOR EACH ROW WHEN (NEW.rounding_mode IS NULL)
  EXECUTE FUNCTION orders_fill_rounding_mode();

-- With the trigger in place no order is left without its rounding, so a reprice never falls back to
-- the store's live setting.
ALTER TABLE orders ALTER COLUMN rounding_mode SET NOT NULL;

CREATE FUNCTION order_items_fill_tax_category() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.tax_category_id_snapshot := (SELECT tax_category_id FROM dishes WHERE id = NEW.dish_id);
  RETURN NEW;
END $$;

CREATE TRIGGER order_items_fill_tax_category BEFORE INSERT ON order_items
  FOR EACH ROW WHEN (NEW.tax_category_id_snapshot IS NULL AND NEW.dish_id IS NOT NULL)
  EXECUTE FUNCTION order_items_fill_tax_category();

-- One live ESB order push per order (review follow-up on PR #16, deferred from 0019). A second worker
-- that queues the same push at the same moment hits this index instead of adding a duplicate job.
-- It is safe for the version still serving traffic: since 0019 enqueueOrderPush inserts with
-- ON CONFLICT DO NOTHING and falls back to the existing job. Existing duplicates keep one job,
-- preferring a succeeded one (the POS already has that order), then a running one, then the oldest;
-- the rest are marked dead with a note. Other actions (menu pushes later) may repeat, so the index
-- covers push_order only.
UPDATE integration_jobs j
SET status = 'dead', last_error = 'duplicate of ' || keep.id
FROM (
  SELECT DISTINCT ON (integration_id, entity_type, entity_id) id, integration_id, entity_type, entity_id
  FROM integration_jobs
  WHERE status <> 'dead' AND action = 'push_order'
  ORDER BY integration_id, entity_type, entity_id,
    (status = 'succeeded') DESC, (status = 'running') DESC, created_at, id
) keep
WHERE j.status <> 'dead'
  AND j.action = 'push_order'
  AND j.id <> keep.id
  AND j.integration_id = keep.integration_id
  AND j.entity_type = keep.entity_type
  AND j.entity_id = keep.entity_id;

CREATE UNIQUE INDEX integration_jobs_live_push_uq ON integration_jobs (integration_id, entity_type, entity_id)
  WHERE status <> 'dead' AND action = 'push_order';
