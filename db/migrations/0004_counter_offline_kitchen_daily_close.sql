-- Servana Counter gaps from the schema review (ADR-014):
--   1. Offline sync: Counter writes rows with ids it generates itself and replays them on reconnect.
--   2. Kitchen status per order item (queued > preparing > ready > served).
--   3. Daily close: an immutable end-of-day report per store and business date.

---------------------------------------------------------------- 1. Offline sync
-- Counter creates the uuid of every row it writes, so replaying a batch after a reconnect is an
-- INSERT ... ON CONFLICT (id) DO NOTHING and never creates duplicates. device_created_at is the
-- device clock when the row was made; synced_at is when the server received it. Both stay NULL for
-- rows written online.
ALTER TABLE orders         ADD COLUMN device_created_at timestamptz, ADD COLUMN synced_at timestamptz;
ALTER TABLE payments       ADD COLUMN device_created_at timestamptz, ADD COLUMN synced_at timestamptz;
ALTER TABLE table_sessions ADD COLUMN device_created_at timestamptz, ADD COLUMN synced_at timestamptz,
                           ADD COLUMN device_id uuid REFERENCES ordering_devices(id);
ALTER TABLE cashier_shifts ADD COLUMN device_created_at timestamptz, ADD COLUMN synced_at timestamptz;
ALTER TABLE cash_movements ADD COLUMN device_created_at timestamptz, ADD COLUMN synced_at timestamptz,
                           ADD COLUMN device_id uuid REFERENCES ordering_devices(id);
ALTER TABLE stock_movements ADD COLUMN device_created_at timestamptz, ADD COLUMN synced_at timestamptz,
                           ADD COLUMN device_id uuid REFERENCES ordering_devices(id);
ALTER TABLE print_jobs     ADD COLUMN device_created_at timestamptz, ADD COLUMN synced_at timestamptz,
                           ADD COLUMN device_id uuid REFERENCES ordering_devices(id);

-- A row that arrived through sync came from a device.
ALTER TABLE orders          ADD CHECK (device_created_at IS NULL OR device_id IS NOT NULL);
ALTER TABLE payments        ADD CHECK (device_created_at IS NULL OR device_id IS NOT NULL);
ALTER TABLE table_sessions  ADD CHECK (device_created_at IS NULL OR device_id IS NOT NULL);
ALTER TABLE cashier_shifts  ADD CHECK (device_created_at IS NULL OR device_id IS NOT NULL);
ALTER TABLE cash_movements  ADD CHECK (device_created_at IS NULL OR device_id IS NOT NULL);
ALTER TABLE stock_movements ADD CHECK (device_created_at IS NULL OR device_id IS NOT NULL);
ALTER TABLE print_jobs      ADD CHECK (device_created_at IS NULL OR device_id IS NOT NULL);

-- Offline, Counter cannot reach a payment gateway: an offline payment is cash or a standalone EDC
-- (integration_id NULL, approval code in reference_no). QRIS and e-wallets need a connection.
ALTER TABLE payments ADD CONSTRAINT payments_offline_without_gateway
  CHECK (device_created_at IS NULL OR integration_id IS NULL);

-- Each shift belongs to one business date, so the daily close can find it.
ALTER TABLE cashier_shifts ADD COLUMN business_date date;

ALTER TABLE ordering_devices
  ADD COLUMN last_synced_at timestamptz,
  ADD COLUMN sync_cursor    text;          -- opaque position of the last menu/config pull

-- One row per push or pull, for support ("why is this order missing?").
CREATE TABLE device_sync_runs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id        uuid NOT NULL REFERENCES ordering_devices(id),
  direction        text NOT NULL CHECK (direction IN ('push','pull')),
  started_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  records_received int NOT NULL DEFAULT 0,
  records_applied  int NOT NULL DEFAULT 0,   -- new rows; replays of known ids are not counted
  records_rejected int NOT NULL DEFAULT 0,
  status           text NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','partial','failed')),
  error            text,
  app_version      text
);
CREATE INDEX device_sync_runs_device ON device_sync_runs (device_id, started_at DESC);

-- A synced row the server refused (dish deleted meanwhile, shift already closed...). The payload is
-- kept so staff can fix and replay it; nothing a device sent is dropped silently.
CREATE TABLE device_sync_rejects (
  id          bigserial PRIMARY KEY,
  run_id      uuid NOT NULL REFERENCES device_sync_runs(id) ON DELETE CASCADE,
  table_name  text NOT NULL,
  record_id   uuid NOT NULL,
  reason      text NOT NULL,
  payload     jsonb NOT NULL,
  resolved_at timestamptz,
  resolved_by uuid REFERENCES memberships(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_sync_rejects_open ON device_sync_rejects (run_id) WHERE resolved_at IS NULL;

---------------------------------------------------------------- 2. Kitchen status per item
-- Only top-level items are cooked; customization rows (depth > 0) follow their item and keep NULL.
ALTER TABLE order_items
  ADD COLUMN kitchen_status text CHECK (kitchen_status IN ('queued','preparing','ready','served','cancelled')),
  ADD COLUMN preparing_at   timestamptz,
  ADD COLUMN ready_at       timestamptz,
  ADD COLUMN served_at      timestamptz,
  ADD COLUMN kitchen_updated_by uuid REFERENCES memberships(id);
UPDATE order_items SET kitchen_status = 'queued' WHERE depth = 0;
ALTER TABLE order_items ADD CONSTRAINT order_items_kitchen_status_top_level
  CHECK ((depth = 0) = (kitchen_status IS NOT NULL));

-- Sets the status on insert, keeps it moving forward, stamps the time of each step, and cancels an
-- item that is voided before it was served.
CREATE FUNCTION order_item_kitchen_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rank_old int; rank_new int;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.depth = 0 THEN NEW.kitchen_status := coalesce(NEW.kitchen_status, 'queued'); END IF;
    RETURN NEW;
  END IF;

  IF NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL AND NEW.depth = 0
     AND NEW.kitchen_status NOT IN ('served','cancelled') THEN
    NEW.kitchen_status := 'cancelled';
  END IF;

  IF NEW.kitchen_status IS DISTINCT FROM OLD.kitchen_status THEN
    IF OLD.kitchen_status IN ('served','cancelled') THEN
      RAISE EXCEPTION 'item % is already %', OLD.id, OLD.kitchen_status;
    END IF;
    IF NEW.kitchen_status <> 'cancelled' THEN
      rank_old := array_position(ARRAY['queued','preparing','ready','served'], OLD.kitchen_status);
      rank_new := array_position(ARRAY['queued','preparing','ready','served'], NEW.kitchen_status);
      IF rank_new < rank_old THEN
        RAISE EXCEPTION 'kitchen status cannot go back from % to %', OLD.kitchen_status, NEW.kitchen_status;
      END IF;
      -- Skipping a step (queued straight to ready) stamps the skipped steps too.
      IF rank_new >= 2 THEN NEW.preparing_at := coalesce(NEW.preparing_at, now()); END IF;
      IF rank_new >= 3 THEN NEW.ready_at     := coalesce(NEW.ready_at, now()); END IF;
      IF rank_new >= 4 THEN NEW.served_at    := coalesce(NEW.served_at, now()); END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_items_kitchen_status BEFORE INSERT OR UPDATE ON order_items
  FOR EACH ROW EXECUTE FUNCTION order_item_kitchen_status();

CREATE INDEX order_items_kitchen_open ON order_items (order_id)
  WHERE kitchen_status IN ('queued','preparing','ready');

---------------------------------------------------------------- 3. Daily close
-- The daily close is a snapshot: rows are never updated or deleted. An order synced after the close
-- (offline Counter) or a later refund is handled by closing again, which writes a new version that
-- supersedes the previous one. latest_daily_closings shows the current version per day.
CREATE TABLE daily_closings (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id           uuid NOT NULL,
  store_id              uuid NOT NULL,
  business_date         date NOT NULL,
  version               int  NOT NULL DEFAULT 1 CHECK (version > 0),
  supersedes_id         uuid REFERENCES daily_closings(id),
  closed_by             uuid REFERENCES memberships(id),
  closed_via            text NOT NULL CHECK (closed_via IN ('web_admin','console','system')),
  device_id             uuid REFERENCES ordering_devices(id),
  closed_at             timestamptz NOT NULL DEFAULT now(),
  order_count           int    NOT NULL,   -- orders that were placed (not unpaid-expired or cancelled)
  cancelled_order_count int    NOT NULL,
  guest_count           int    NOT NULL,
  gross_sales           bigint NOT NULL,   -- sum of subtotals
  discount_total        bigint NOT NULL,
  charge_total          bigint NOT NULL,   -- tax + service + other charges
  rounding_total        bigint NOT NULL,
  net_sales             bigint NOT NULL,   -- sum of grand totals
  paid_total            bigint NOT NULL,   -- payments received through the platform
  refund_count          int    NOT NULL,
  refund_total          bigint NOT NULL,
  void_item_count       int    NOT NULL,
  void_amount           bigint NOT NULL,
  shift_count           int    NOT NULL,
  open_shift_count      int    NOT NULL,   -- shifts still open when the day was closed
  cash_expected         bigint NOT NULL,
  cash_counted          bigint NOT NULL,
  cash_difference       bigint GENERATED ALWAYS AS (cash_counted - cash_expected) STORED,
  note                  text,
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id),
  UNIQUE (store_id, business_date, version),
  UNIQUE (supersedes_id),
  CHECK ((version = 1) = (supersedes_id IS NULL))
);

CREATE TABLE daily_closing_payments (
  closing_id          uuid NOT NULL REFERENCES daily_closings(id),
  payment_method_code text NOT NULL REFERENCES payment_methods(code),
  display_name        text NOT NULL,
  payment_count       int    NOT NULL,
  amount              bigint NOT NULL,
  fee_amount          bigint NOT NULL,
  refund_amount       bigint NOT NULL,
  PRIMARY KEY (closing_id, payment_method_code)
);

CREATE TABLE daily_closing_channels (
  closing_id  uuid NOT NULL REFERENCES daily_closings(id),
  channel     text NOT NULL REFERENCES channels(code),
  source      text NOT NULL,              -- web, qr_table, kiosk, console, aggregator, pos
  order_count int    NOT NULL,
  net_sales   bigint NOT NULL,
  PRIMARY KEY (closing_id, channel, source)
);

CREATE TABLE daily_closing_cashiers (
  closing_id      uuid NOT NULL REFERENCES daily_closings(id),
  membership_id   uuid NOT NULL REFERENCES memberships(id),
  cashier_name    text NOT NULL,
  shift_count     int    NOT NULL,
  order_count     int    NOT NULL,        -- orders the cashier entered on Counter
  net_sales       bigint NOT NULL,
  payment_total   bigint NOT NULL,        -- payments the cashier received
  cash_expected   bigint NOT NULL,
  cash_counted    bigint NOT NULL,
  cash_difference bigint GENERATED ALWAYS AS (cash_counted - cash_expected) STORED,
  PRIMARY KEY (closing_id, membership_id)
);

CREATE TABLE daily_closing_dishes (
  closing_id  uuid NOT NULL REFERENCES daily_closings(id),
  dish_id     uuid NOT NULL REFERENCES dishes(id),
  dish_name   text NOT NULL,
  qty         int    NOT NULL,
  amount      bigint NOT NULL,            -- item plus its customizations
  PRIMARY KEY (closing_id, dish_id)
);

CREATE FUNCTION reject_snapshot_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is a closed report and cannot be changed; close the day again instead', TG_TABLE_NAME;
END $$;
CREATE TRIGGER daily_closings_immutable BEFORE UPDATE OR DELETE ON daily_closings
  FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER daily_closing_payments_immutable BEFORE UPDATE OR DELETE ON daily_closing_payments
  FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER daily_closing_channels_immutable BEFORE UPDATE OR DELETE ON daily_closing_channels
  FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER daily_closing_cashiers_immutable BEFORE UPDATE OR DELETE ON daily_closing_cashiers
  FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
CREATE TRIGGER daily_closing_dishes_immutable BEFORE UPDATE OR DELETE ON daily_closing_dishes
  FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();

CREATE VIEW latest_daily_closings AS
SELECT dc.* FROM daily_closings dc
WHERE NOT EXISTS (SELECT 1 FROM daily_closings n WHERE n.supersedes_id = dc.id);

-- Builds the snapshot for one store and business date and returns its id. Everything is attributed
-- to the business date of the order it belongs to: a table-session payment to the session's first
-- order, a refund to the order it refunds. Voided rows (items and their customizations) are left
-- out of dish sales and reported as voids.
CREATE FUNCTION close_business_day(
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
    shift_count, open_shift_count, cash_expected, cash_counted)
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
    (SELECT count(*) FROM _day_items i JOIN order_items oi ON oi.id = i.id WHERE oi.depth = 0 AND i.voided_at IS NOT NULL),
    (SELECT coalesce(sum(line_total), 0) FROM _day_items WHERE voided_at IS NOT NULL),
    (SELECT count(*) FROM _day_shifts),
    (SELECT count(*) FROM _day_shifts WHERE status = 'open'),
    (SELECT coalesce(sum(expected_cash), 0) FROM _day_shifts WHERE status = 'closed'),
    (SELECT coalesce(sum(counted_cash), 0) FROM _day_shifts WHERE status = 'closed')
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

INSERT INTO permissions (code, module, description) VALUES
  ('order.kitchen', 'order', 'Ubah status masak item (dimasak, siap, diantar)'),
  ('report.read', 'report', 'Lihat laporan penjualan dan tutup hari'),
  ('report.close_day', 'report', 'Tutup hari dan simpan laporan harian');
