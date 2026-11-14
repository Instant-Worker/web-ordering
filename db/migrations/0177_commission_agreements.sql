-- Commission agreements per merchant (ADM-02, ADR-113/114). A rate is proposed by one platform person and approved by
-- another; it applies from a date that is not in the past, never backwards. With no approved agreement a merchant pays
-- the platform default (platform_settings.commission_default_bps). Rates are basis points (200 = 2%).
CREATE TABLE commission_agreements (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid        NOT NULL REFERENCES merchants(id),
  rate_bps      integer     NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  effective_from date       NOT NULL,
  status        text        NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected', 'cancelled')),
  note          text,
  proposed_by   uuid        NOT NULL REFERENCES users(id),
  proposed_at   timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid        REFERENCES users(id),
  decided_at    timestamptz,
  decision_note text,
  CHECK ((status = 'proposed') = (decided_by IS NULL)),
  CHECK (decided_by IS NULL OR decided_by <> proposed_by OR status = 'cancelled')
);
CREATE UNIQUE INDEX commission_agreements_one_open ON commission_agreements (merchant_id) WHERE status = 'proposed';
CREATE INDEX commission_agreements_merchant ON commission_agreements (merchant_id, effective_from DESC);
