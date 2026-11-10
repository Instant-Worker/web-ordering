-- Servana Pay: initial schema (docs/prd/payment-service.md section 7).
-- Money is integer rupiah (bigint). Every merchant-owned row carries merchant_id. Ids are uuid v7
-- made by the service (no default here). Gateway secrets are ciphertext only (envelope encryption).

CREATE TABLE merchants (
  merchant_id   uuid PRIMARY KEY,
  slug          text NOT NULL UNIQUE,
  name          text NOT NULL,
  -- Time after expires_at in which a confirmation is still accepted (PAY-D14, section 8.4).
  grace_seconds integer NOT NULL DEFAULT 180 CHECK (grace_seconds BETWEEN 0 AND 3600),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE clients (
  client_id   uuid PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  secret_hash text NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE client_grants (
  client_id   uuid NOT NULL REFERENCES clients,
  merchant_id uuid NOT NULL REFERENCES merchants,
  PRIMARY KEY (client_id, merchant_id)
);

CREATE TABLE provider_secrets (
  secret_id   uuid PRIMARY KEY,
  merchant_id uuid NOT NULL REFERENCES merchants,
  ciphertext  bytea NOT NULL,
  dek_id      text NOT NULL,
  key_version integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE provider_configs (
  provider_config_id uuid PRIMARY KEY,
  merchant_id        uuid NOT NULL REFERENCES merchants,
  provider           text NOT NULL,
  environment        text NOT NULL CHECK (environment IN ('sandbox', 'live')),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sandbox_ok', 'active', 'degraded', 'disabled')),
  config             jsonb NOT NULL DEFAULT '{}',
  secret_ref         uuid REFERENCES provider_secrets,
  webhook_secret_ref uuid REFERENCES provider_secrets,
  verified_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, provider, environment)
);

CREATE TABLE enabled_methods (
  enabled_method_id  uuid PRIMARY KEY,
  merchant_id        uuid NOT NULL REFERENCES merchants,
  store_id           uuid,                 -- null = every store of the merchant
  provider_config_id uuid NOT NULL REFERENCES provider_configs,
  method             text NOT NULL,        -- Servana method code: qris, va_bca, cashier, ...
  enabled            boolean NOT NULL DEFAULT true,
  priority           integer NOT NULL DEFAULT 0,
  min_amount         bigint CHECK (min_amount >= 0),
  max_amount         bigint CHECK (max_amount > 0),
  fee_payer          text NOT NULL DEFAULT 'merchant' CHECK (fee_payer IN ('merchant', 'customer'))
);
CREATE UNIQUE INDEX enabled_methods_scope ON enabled_methods (merchant_id, COALESCE(store_id, '00000000-0000-0000-0000-000000000000'), provider_config_id, method);

CREATE TABLE payments (
  payment_id    uuid PRIMARY KEY,
  merchant_id   uuid NOT NULL REFERENCES merchants,
  store_id      uuid,
  client_id     uuid NOT NULL REFERENCES clients,
  reference     text NOT NULL CHECK (length(reference) BETWEEN 1 AND 128),
  purpose       text NOT NULL DEFAULT 'order',
  amount        bigint NOT NULL CHECK (amount > 0),
  currency      text NOT NULL DEFAULT 'IDR' CHECK (currency = 'IDR'),
  method        text,
  status        text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'pending', 'paid', 'partially_refunded', 'refunded', 'failed', 'expired', 'cancelled')),
  substatus     text CHECK (substatus IN ('grace', 'review')),
  version       integer NOT NULL DEFAULT 1,
  livemode      boolean NOT NULL DEFAULT false,
  description   text,
  metadata      jsonb NOT NULL DEFAULT '{}',
  expires_at    timestamptz NOT NULL,
  accept_until  timestamptz NOT NULL,      -- expires_at + the merchant's grace period
  paid_at       timestamptz,
  expired_at    timestamptz,
  cancelled_at  timestamptz,
  cancel_reason text CHECK (cancel_reason IN ('expired_unpaid', 'late_payment', 'duplicate_payment', 'underpaid', 'client_cancelled', 'staff_cancelled', 'provider_cancelled', 'replaced_by_other_attempt')),
  cancelled_by  text CHECK (cancelled_by IN ('system', 'client', 'staff')),
  cancel_detail jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (accept_until >= expires_at),
  UNIQUE (client_id, reference, purpose)
);
CREATE INDEX payments_merchant_updated ON payments (merchant_id, updated_at);
CREATE INDEX payments_open ON payments (accept_until) WHERE status IN ('created', 'pending');

CREATE TABLE attempts (
  attempt_id         uuid PRIMARY KEY,
  payment_id         uuid NOT NULL REFERENCES payments,
  merchant_id        uuid NOT NULL REFERENCES merchants,
  provider_config_id uuid REFERENCES provider_configs,
  provider           text NOT NULL,
  provider_ref       text NOT NULL,        -- made by Pay, never reused (Midtrans order_id rule)
  method             text NOT NULL,
  status             text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'requires_action', 'pending', 'succeeded', 'failed', 'expired', 'cancelled')),
  instruction        jsonb,
  provider_fee       bigint CHECK (provider_fee >= 0),
  paid_amount        bigint CHECK (paid_amount >= 0),
  request_hash       text,
  failure_code       text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  -- Stricter than the PRD (provider_config_id, provider_ref): a ref is never shared by sandbox and live.
  UNIQUE (provider, provider_ref)
);
-- At most one attempt of a payment can succeed (PAY-D5).
CREATE UNIQUE INDEX attempts_one_success ON attempts (payment_id) WHERE status = 'succeeded';
CREATE INDEX attempts_payment ON attempts (payment_id);

CREATE TABLE refunds (
  refund_id           uuid PRIMARY KEY,
  payment_id          uuid NOT NULL REFERENCES payments,
  attempt_id          uuid REFERENCES attempts,
  merchant_id         uuid NOT NULL REFERENCES merchants,
  amount              bigint NOT NULL CHECK (amount > 0),
  reason              text NOT NULL,
  automatic           boolean NOT NULL DEFAULT false,
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'pending_manual')),
  mode                text NOT NULL DEFAULT 'provider' CHECK (mode IN ('provider', 'manual')),
  provider_refund_ref text,
  idempotency_key     text NOT NULL,
  requested_by        text NOT NULL,
  failure_code        text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_id, idempotency_key)
);
CREATE INDEX refunds_payment ON refunds (payment_id);

CREATE TABLE webhook_events_in (
  webhook_event_id   uuid PRIMARY KEY,
  provider           text NOT NULL,
  provider_config_id uuid REFERENCES provider_configs,
  dedupe_key         text NOT NULL,
  headers_redacted   jsonb NOT NULL,
  body_redacted      jsonb NOT NULL,
  verified           boolean NOT NULL,
  error              text,
  received_at        timestamptz NOT NULL DEFAULT now(),
  processed_at       timestamptz,
  UNIQUE (provider, dedupe_key)
);

-- Gapless per-merchant cursor: the service increments last_seq in the same transaction that inserts
-- the event, so a reader that has seen seq N has seen every event up to N.
CREATE TABLE merchant_event_cursors (
  merchant_id uuid PRIMARY KEY REFERENCES merchants,
  last_seq    bigint NOT NULL DEFAULT 0
);

CREATE TABLE events (
  merchant_id     uuid NOT NULL REFERENCES merchants,
  seq             bigint NOT NULL,
  event_id        uuid NOT NULL UNIQUE,
  payment_id      uuid REFERENCES payments,
  type            text NOT NULL,
  payment_version integer,
  livemode        boolean NOT NULL,
  data            jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, seq)
);

CREATE TABLE subscriptions_out (
  subscription_id    uuid PRIMARY KEY,
  client_id          uuid NOT NULL REFERENCES clients,
  url                text NOT NULL CHECK (url LIKE 'https://%'),
  signing_secret_ref uuid REFERENCES provider_secrets,
  event_types        text[] NOT NULL DEFAULT '{}',
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled'))
);

CREATE TABLE deliveries_out (
  delivery_id     uuid PRIMARY KEY,
  subscription_id uuid NOT NULL REFERENCES subscriptions_out,
  merchant_id     uuid NOT NULL,
  seq             bigint NOT NULL,
  attempt         integer NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead')),
  next_attempt_at timestamptz,
  response_code   integer,
  FOREIGN KEY (merchant_id, seq) REFERENCES events (merchant_id, seq),
  UNIQUE (subscription_id, merchant_id, seq)
);

CREATE TABLE idempotency_keys (
  client_id    uuid NOT NULL REFERENCES clients,
  key          text NOT NULL CHECK (length(key) BETWEEN 1 AND 128),
  request_hash text NOT NULL,
  status_code  integer NOT NULL,
  response     jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, key)
);

-- Append-only: the basis for reconciliation and, later, commission (ADR-113).
CREATE TABLE ledger_entries (
  ledger_entry_id uuid PRIMARY KEY,
  merchant_id     uuid NOT NULL REFERENCES merchants,
  payment_id      uuid NOT NULL REFERENCES payments,
  entry_type      text NOT NULL CHECK (entry_type IN ('charge', 'fee', 'refund', 'adjustment', 'overpaid')),
  amount          bigint NOT NULL,
  source          text NOT NULL CHECK (source IN ('webhook', 'status_check', 'manual', 'fake')),
  ref             text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  audit_id    uuid PRIMARY KEY,
  merchant_id uuid,
  actor       text NOT NULL,
  action      text NOT NULL,
  object_type text NOT NULL,
  object_id   text,
  detail      jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reconciliation_runs (
  run_id             uuid PRIMARY KEY,
  merchant_id        uuid NOT NULL REFERENCES merchants,
  provider_config_id uuid NOT NULL REFERENCES provider_configs,
  range_from         timestamptz NOT NULL,
  range_to           timestamptz NOT NULL,
  checked            integer NOT NULL DEFAULT 0,
  mismatched         integer NOT NULL DEFAULT 0,
  result             text NOT NULL DEFAULT 'ok' CHECK (result IN ('ok', 'mismatch', 'error')),
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- ledger_entries, events and audit_log are append-only: block UPDATE and DELETE.
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON events FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_change();
