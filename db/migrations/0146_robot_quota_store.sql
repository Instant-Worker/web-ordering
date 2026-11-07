-- Kak Servi quota per branch (ROB-01c, ADR-107). The merchant total stays in wa_ai_quota (ADR-090); this adds
-- an optional cap per branch and channel inside it, and the owner's request for more.

-- One row per branch and channel. `quota` null: the branch has no cap of its own and spends from the merchant total.
-- `period_start` is the first day of the Asia/Jakarta month the count belongs to; the first charge of a later month
-- starts it again at 1. Only 'wa' is charged today; 'web' comes with the web route.
CREATE TABLE robot_quota_store (
  merchant_id  uuid        NOT NULL REFERENCES merchants(id),
  store_id     uuid        NOT NULL REFERENCES stores(id),
  channel      text        NOT NULL CHECK (channel IN ('wa', 'web')),
  period_start date        NOT NULL,
  quota        integer     CHECK (quota >= 0),
  used         integer     NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, store_id, channel)
);

-- "Minta tambah kuota": one open request per merchant and channel, so a second tap changes nothing. A Servana
-- admin who resets or raises the quota closes it.
CREATE TABLE robot_quota_requests (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid        NOT NULL REFERENCES merchants(id),
  channel     text        NOT NULL CHECK (channel IN ('wa', 'web')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE UNIQUE INDEX robot_quota_requests_open ON robot_quota_requests (merchant_id, channel) WHERE resolved_at IS NULL;
