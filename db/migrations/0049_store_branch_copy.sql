-- #160, ADR-059: a store made in one screen, QR replacement with undo, and copies from one store to
-- many with an undo per target. Additive only, so the previous app version keeps working.

-- The new-store form sends one key per opened form; a second submit of the same form returns the store
-- the first one made instead of a second store.
ALTER TABLE stores ADD COLUMN creation_key uuid;
CREATE UNIQUE INDEX stores_merchant_creation_key ON stores (merchant_id, creation_key) WHERE creation_key IS NOT NULL;

-- "Ganti QR" keeps the token it replaced for a few minutes, so "Batalkan" can put the printed QR back.
-- Never read by the guest menu: only qr_token opens a table.
ALTER TABLE dining_tables ADD COLUMN previous_qr_token text;

-- One row per target store of a copy. `snapshot` is the target's data before the copy, per copied
-- group, as the copy groups read it; `after_hash` is the hash of the target's rows right after the copy.
-- An undo is allowed while the target still hashes to `after_hash` (nobody changed it since).
CREATE TABLE store_copies (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL REFERENCES merchants(id),
  batch_id           uuid NOT NULL,
  source_store_id    uuid NOT NULL REFERENCES stores(id),
  target_store_id    uuid NOT NULL REFERENCES stores(id),
  groups             text[] NOT NULL,
  keep_target_prices boolean NOT NULL,
  snapshot           jsonb NOT NULL,
  after_hash         text NOT NULL,
  changes            jsonb NOT NULL DEFAULT '[]',
  created_by         uuid REFERENCES memberships(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  undone_at          timestamptz,
  undone_by          uuid REFERENCES memberships(id),
  CHECK (source_store_id <> target_store_id),
  UNIQUE (merchant_id, batch_id, target_store_id)
);
CREATE INDEX store_copies_target ON store_copies (merchant_id, target_store_id, created_at DESC);

-- The new store's page reads its copy record from settings_audit_log on every view (getBranchCopyRecord),
-- and the menu history reads one record's rows; without this both scan the merchant's whole history.
-- A plain CREATE INDEX, on purpose: migrate() runs each file in one transaction, where CONCURRENTLY is not
-- allowed, so writes to settings_audit_log wait for the build. The table is small enough today for that
-- to be a short pause at container start.
CREATE INDEX settings_audit_log_target ON settings_audit_log (merchant_id, table_name, record_id, created_at DESC);
