-- Midtrans Snap payments for stores that take payment first (ADR-034).

---------------------------------------------------------------- 1. What the gateway told us about a payment
-- provider_ref already holds the gateway's order id (for Midtrans, our payment id). These record the
-- rest of what INTEGRATIONS.md asks for: the Snap token, the gateway's transaction id, payment type,
-- raw transaction and fraud status, and which verified source changed the payment.
ALTER TABLE payments
  ADD COLUMN provider_token          text,
  ADD COLUMN provider_transaction_id text,
  ADD COLUMN provider_payment_type   text,
  ADD COLUMN provider_status         text,
  ADD COLUMN provider_fraud_status   text,
  ADD COLUMN verified_via            text CHECK (verified_via IN ('notification','status_check')),
  ADD COLUMN status_checked_at       timestamptz;

-- One gateway transaction settles one payment.
CREATE UNIQUE INDEX payments_provider_transaction_uq ON payments (integration_id, provider_transaction_id)
  WHERE provider_transaction_id IS NOT NULL;

-- At most one gateway payment waits per order, so two taps cannot open two Snap payments for it.
CREATE UNIQUE INDEX payments_one_pending_gateway_per_order ON payments (order_id)
  WHERE status = 'pending' AND order_id IS NOT NULL AND integration_id IS NOT NULL;

-- The expiry sweep looks for pending gateway payments past their time.
CREATE INDEX payments_pending_expiry ON payments (expires_at)
  WHERE status = 'pending' AND integration_id IS NOT NULL;

---------------------------------------------------------------- 2. Gateway secrets, encrypted
-- integrations.credentials_ref was planned as a pointer to a secret manager; there is none yet. The
-- secret is encrypted by the application (AES-256-GCM, PAYMENT_SECRETS_KEY) and kept apart from
-- integrations, so a query that selects an integration never carries it. The composite key ties the
-- secret to its merchant's integration.
ALTER TABLE integrations ADD CONSTRAINT integrations_merchant_id_id_key UNIQUE (merchant_id, id);

CREATE TABLE integration_secrets (
  integration_id uuid PRIMARY KEY,
  merchant_id    uuid NOT NULL REFERENCES merchants(id),
  ciphertext     text NOT NULL,
  -- The last four characters, so Studio can show which key is stored without decrypting it.
  hint           text NOT NULL CHECK (char_length(hint) <= 4),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, integration_id) REFERENCES integrations(merchant_id, id) ON DELETE CASCADE
);
