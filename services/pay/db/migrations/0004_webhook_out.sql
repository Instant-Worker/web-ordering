-- PAY-04b: outgoing webhooks. The signing secret has to be read back to sign each delivery, so it is kept
-- encrypted (AES-256-GCM, key from PAY_SECRETS_KEY) on the subscription instead of in provider_secrets, which
-- belongs to a merchant. No subscription exists before this migration.
ALTER TABLE subscriptions_out
  DROP COLUMN signing_secret_ref,
  ADD COLUMN signing_secret_enc bytea NOT NULL,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX deliveries_out_due ON deliveries_out (next_attempt_at) WHERE status = 'pending';
