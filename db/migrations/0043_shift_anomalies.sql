-- Cashier shift anomalies (ADR-053). One row per closed shift: the numbers it was judged on, the
-- score and its reasons, and the owner's label. Rows are worked out again from Counter's own tables
-- at any time (rules_version says which rules wrote them); only the label is kept across a recompute.
-- Additive: the previous app version never reads this table.

CREATE TABLE shift_anomalies (
  shift_id      uuid PRIMARY KEY REFERENCES cashier_shifts(id) ON DELETE CASCADE,
  merchant_id   uuid NOT NULL REFERENCES merchants(id),
  store_id      uuid NOT NULL REFERENCES stores(id),
  cashier_id    uuid NOT NULL REFERENCES memberships(id),   -- the shift's opened_by
  business_date date NOT NULL,
  closed_at     timestamptz NOT NULL,
  metrics       jsonb NOT NULL,                              -- integer rupiah and counts (ShiftMetrics)
  reasons       jsonb NOT NULL DEFAULT '[]',                 -- [{signal, points, value, text, ...}]
  score         int NOT NULL CHECK (score BETWEEN 0 AND 100),
  flagged       boolean NOT NULL,
  rules_version int NOT NULL,
  computed_at   timestamptz NOT NULL DEFAULT now(),
  label         text CHECK (label IN ('wajar','perlu_dicek')),
  labeled_by    uuid REFERENCES memberships(id),
  labeled_at    timestamptz,
  CHECK ((label IS NULL) = (labeled_by IS NULL)),
  CHECK ((label IS NULL) = (labeled_at IS NULL))
);
-- Baselines read a store's (and a cashier's) last 28 business days; the list reads flagged rows by date.
CREATE INDEX shift_anomalies_store_date ON shift_anomalies (merchant_id, store_id, business_date);
CREATE INDEX shift_anomalies_cashier_date ON shift_anomalies (cashier_id, business_date);

-- The owner's warning thresholds (ADR-053), as a history: the latest row per signal is the merchant's
-- value, NULL means "back to the default". Who changed what, when, and from which value stays visible.
CREATE TABLE shift_anomaly_threshold_changes (
  id          bigserial PRIMARY KEY,
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  signal      text NOT NULL CHECK (signal IN ('void_after_print','manual_discount','cash_difference')),
  value       bigint CHECK (value > 0),                    -- item count or rupiah; NULL = default
  previous    bigint NOT NULL,                             -- the value in force before, default included
  changed_by  uuid NOT NULL REFERENCES memberships(id),
  changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shift_anomaly_threshold_changes_merchant ON shift_anomaly_threshold_changes (merchant_id, signal, id DESC);
