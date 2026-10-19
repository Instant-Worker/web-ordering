-- Starter pack (#400 unit 8, ADR-069): one tap sets up points, one reward and three automatic
-- messages. A programme has a mode; only 'points' exists now, and the stamp card (#405) widens the
-- CHECK. Each tap is a run that records the state before it, so "Batalkan" (for 6 seconds, then
-- from Riwayat) restores exactly what that run changed, whatever the mode.
-- Additive only: the previous app version ignores the column and the table.
ALTER TABLE crm_programs
  ADD COLUMN mode text NOT NULL DEFAULT 'points' CONSTRAINT crm_programs_mode_check CHECK (mode IN ('points'));

CREATE TABLE crm_setup_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid NOT NULL,
  -- One per tap: a double tap returns the first run.
  creation_key text NOT NULL CHECK (length(creation_key) BETWEEN 8 AND 80),
  mode         text NOT NULL CONSTRAINT crm_setup_runs_mode_check CHECK (mode IN ('points')),
  -- The preset applied, such as 'points.v1' (src/server/crm/starter.ts).
  preset       text NOT NULL CHECK (preset ~ '^[a-z_]{1,20}\.v[0-9]{1,3}$'),
  -- The programme row before the run, or null when there was none.
  before       jsonb NOT NULL,
  -- What the run made or switched on: the reward and automations it created.
  applied      jsonb NOT NULL,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  undone_at    timestamptz,
  undone_by    uuid,
  UNIQUE (merchant_id, creation_key),
  UNIQUE (merchant_id, id)
);
CREATE INDEX crm_setup_runs_merchant_idx ON crm_setup_runs (merchant_id, created_at DESC);
