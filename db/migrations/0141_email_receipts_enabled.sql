-- Struk email per merchant (issue #923, ADR-071 amendment): a merchant can turn the struk by email off.
-- The env switch EMAIL_RECEIPTS stays the platform's master switch: off there, no merchant sends.
-- Default true keeps what the code did before: env on meant every merchant sent. Additive; no data is rewritten.
-- Merchant level only: read in code with the other newer settings, not through effective_store_settings (ADR-050).
ALTER TABLE merchant_settings
  ADD COLUMN email_receipts_enabled boolean NOT NULL DEFAULT true;
