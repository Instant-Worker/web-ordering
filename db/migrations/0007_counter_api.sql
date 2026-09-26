-- Servana Counter API (ADR-017): device pairing, cashier sessions on a device, one idempotency log
-- for every command a device sends (online or replayed from offline), and the reference rows the
-- cashier flows need.

---------------------------------------------------------------- Device pairing
-- Servana Studio creates a device with a one-time pairing code; the app exchanges it for a device
-- token (only its SHA-256 is kept in ordering_devices.device_token_hash).
ALTER TABLE ordering_devices ADD COLUMN pairing_expires_at timestamptz;
ALTER TABLE ordering_devices ADD COLUMN paired_at timestamptz;

---------------------------------------------------------------- Cashier sessions
-- A cashier signs in with email and password on a paired device. The session belongs to that device:
-- a request needs both the device token and the session token.
CREATE TABLE counter_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id     uuid NOT NULL REFERENCES ordering_devices(id),
  membership_id uuid NOT NULL REFERENCES memberships(id),
  token_hash    text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX counter_sessions_device_active ON counter_sessions (device_id) WHERE revoked_at IS NULL;

---------------------------------------------------------------- Command log (idempotency)
-- Every write from Counter carries a command id the device generated. The first time it is applied,
-- its result is stored here in the same transaction; a replay (lost response, offline sync) returns
-- the stored result and changes nothing.
CREATE TABLE counter_commands (
  id                uuid PRIMARY KEY,
  device_id         uuid NOT NULL REFERENCES ordering_devices(id),
  membership_id     uuid REFERENCES memberships(id),
  type              text NOT NULL,
  device_created_at timestamptz,
  sync_run_id       uuid REFERENCES device_sync_runs(id),
  result            jsonb NOT NULL,
  received_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX counter_commands_device ON counter_commands (device_id, received_at DESC);

---------------------------------------------------------------- Orders taken offline
-- An offline order keeps the prices the device charged (the guest already paid them). The server
-- prices it again on arrival and keeps the difference (server total - device total) for review;
-- NULL for orders priced by the server.
ALTER TABLE orders ADD COLUMN offline_price_diff bigint;

CREATE INDEX orders_shift ON orders (shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX orders_table_session ON orders (table_session_id) WHERE table_session_id IS NOT NULL;
CREATE INDEX payments_shift ON payments (shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX payments_order ON payments (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX payments_table_session ON payments (table_session_id) WHERE table_session_id IS NOT NULL;
CREATE INDEX cash_movements_shift ON cash_movements (shift_id);
-- What to print, as a document the app lays out for its paper width (ESC/POS is the app's job). Kept
-- so a queued job can be printed by the device that holds the printer, and reprinted as it was.
ALTER TABLE print_jobs ADD COLUMN document jsonb;

CREATE INDEX print_jobs_store_queued ON print_jobs (store_id, created_at) WHERE status = 'queued';

---------------------------------------------------------------- Reference data
-- Card payments on a standalone EDC: the approval code goes in payments.reference_no.
INSERT INTO payment_methods (code, type, display_name, is_active) VALUES
  ('edc_debit', 'card_present', 'Kartu debit (EDC)', true),
  ('edc_credit', 'card_present', 'Kartu kredit (EDC)', true);

INSERT INTO permissions (code, module, description) VALUES
  ('counter.access', 'counter', 'Masuk ke Servana Counter'),
  ('device.manage', 'counter', 'Daftarkan dan nonaktifkan perangkat kasir'),
  ('order.create', 'order', 'Buat pesanan di kasir'),
  ('order.void', 'order', 'Batalkan item pesanan (void) dengan alasan'),
  ('order.discount', 'order', 'Beri diskon manual dengan alasan'),
  ('order.cancel', 'order', 'Batalkan pesanan yang belum dibayar'),
  ('payment.take', 'payment', 'Terima pembayaran tunai dan EDC'),
  ('shift.manage', 'counter', 'Buka dan tutup shift, catat kas masuk dan keluar'),
  ('stock.manage', 'stock', 'Catat stok masuk, keluar dan stok opname'),
  ('table.manage', 'store', 'Buka, pindah dan tutup meja');

-- Owner roles made at sign-up hold every permission; give them the new ones too.
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r
CROSS JOIN permissions p
WHERE r.is_system AND r.name = 'Owner'
  AND p.code IN ('counter.access','device.manage','order.create','order.void','order.discount','order.cancel',
                 'payment.take','shift.manage','stock.manage','table.manage','order.kitchen','report.read',
                 'report.close_day')
ON CONFLICT DO NOTHING;
