-- STOP SEMUA (#625): a customer can reply STOP SEMUA to withdraw promo consent and also
-- disable account messages (receipts, points earned, summaries) on WhatsApp for their number.
-- OTP (verification codes) is never blocked. The timestamp is per merchant and customer.
-- The column is nullable; null means account messages are on.

ALTER TABLE crm_customers
ADD COLUMN account_messages_off_at timestamptz;

CREATE INDEX crm_customers_account_off ON crm_customers (merchant_id, account_messages_off_at) WHERE account_messages_off_at IS NOT NULL;
