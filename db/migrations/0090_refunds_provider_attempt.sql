-- A late payment for an order its own payment ended is refunded through the gateway (#489 option B,
-- ADR-074). `auto_attempted_at` is the claim on that one automatic attempt: set by a conditional
-- UPDATE, so a retry or a second notification never calls the gateway twice for one refund.
-- `provider_response` keeps the gateway's answer to the refund or cancel call, redacted, for audit.
-- Both stay null on refunds staff return by hand.
ALTER TABLE refunds
  ADD COLUMN IF NOT EXISTS auto_attempted_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_response jsonb;
