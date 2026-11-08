-- Bulk menu edit, data layer (ORD2-09, issue #1098). One new, empty table; no existing table changes.
-- A human batch is written when the owner applies it, already `applied`. Only an AI suggestion is saved as a
-- `draft` (labelled, expires after 7 days) and a person applies it. `ops` is what was sent; `applied_ops` keeps
-- the old and new value of every change, so undo does not depend on settings_audit_log.

CREATE TABLE menu_bulk_batches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL REFERENCES merchants(id),
  created_by      uuid REFERENCES memberships(id) ON DELETE SET NULL,  -- NULL for a platform admin
  source          text NOT NULL CHECK (source IN ('table', 'paste', 'csv', 'ai', 'undo')),
  status          text NOT NULL CHECK (status IN ('draft', 'applied', 'discarded', 'undone')),
  idempotency_key text NOT NULL,
  ops             jsonb NOT NULL CHECK (jsonb_typeof(ops) = 'array'),
  issues          jsonb,
  preview_hash    text,
  applied_ops     jsonb,
  row_count       integer NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  change_count    integer NOT NULL DEFAULT 0 CHECK (change_count >= 0),
  undoes_batch_id uuid REFERENCES menu_bulk_batches(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz,
  applied_at      timestamptz,
  applied_by      uuid REFERENCES memberships(id) ON DELETE SET NULL,
  undone_at       timestamptz,
  undone_by       uuid REFERENCES memberships(id) ON DELETE SET NULL,
  CONSTRAINT menu_bulk_batches_applied_check
    CHECK (status <> 'applied' OR (applied_at IS NOT NULL AND applied_ops IS NOT NULL)),
  CONSTRAINT menu_bulk_batches_undone_check
    CHECK (status <> 'undone' OR undone_at IS NOT NULL),
  CONSTRAINT menu_bulk_batches_draft_ai_check
    CHECK (status <> 'draft' OR (source = 'ai' AND expires_at IS NOT NULL)),
  CONSTRAINT menu_bulk_batches_undo_check
    CHECK ((source = 'undo') = (undoes_batch_id IS NOT NULL))
);

CREATE UNIQUE INDEX menu_bulk_batches_idempotency_uq ON menu_bulk_batches (merchant_id, idempotency_key);
CREATE UNIQUE INDEX menu_bulk_batches_undoes_uq ON menu_bulk_batches (undoes_batch_id) WHERE undoes_batch_id IS NOT NULL;
CREATE INDEX menu_bulk_batches_merchant_created_idx ON menu_bulk_batches (merchant_id, created_at DESC);
