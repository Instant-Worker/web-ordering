-- Optional email in "Poin saya" with double opt-in (#630 part a, ADR-080). A guest whose number is
-- verified by WhatsApp code types an email and, in a separate unticked box, may agree to promos by email.
-- Nothing is attached until the guest opens the link in the confirmation email: the address becomes a
-- verified identity and the promo choice a consent row then, never before. CRM tables only (ADR-018).

-- One row per request. Only a SHA-256 of the link's token is kept. A newer request for the customer
-- closes the older ones (replaced_at), so only the latest link works. A confirmed row stays as the
-- record of what the guest agreed to: the address, the choice, the text version, where and when.
CREATE TABLE crm_email_optins (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id    uuid NOT NULL,
  customer_id    uuid NOT NULL,
  address        text NOT NULL CHECK (address = lower(address) AND address ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND length(address) <= 254),
  -- The promo box was ticked.
  wants_promo    boolean NOT NULL,
  -- Which wording of the box the guest saw (EMAIL_PROMO_TEXT_VERSION).
  text_version   text NOT NULL CHECK (length(text_version) BETWEEN 1 AND 40),
  source         text NOT NULL CHECK (source IN ('poin_saya')),
  token_hash     text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  requested_at   timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  -- Why no email went, for support; the guest's answer is the same either way.
  skipped_reason text CHECK (skipped_reason IN ('address_taken','email_bounced','test_customer','address_limit','send_failed')),
  -- The row is also the send job: the CRM tick sends it after the guest's answer, so every request
  -- answers alike whether an email goes or not. send_after is the claim's lease and the retry time.
  send_after     timestamptz NOT NULL DEFAULT now(),
  attempts       integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  sent_at        timestamptz,
  provider_message_id text CHECK (length(provider_message_id) <= 200),
  confirmed_at   timestamptz,
  replaced_at    timestamptz,
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id)
);
CREATE INDEX crm_email_optins_customer ON crm_email_optins (merchant_id, customer_id, requested_at DESC);
CREATE INDEX crm_email_optins_address ON crm_email_optins (merchant_id, address, requested_at DESC);
CREATE INDEX crm_email_optins_due ON crm_email_optins (send_after)
  WHERE sent_at IS NULL AND skipped_reason IS NULL AND confirmed_at IS NULL AND replaced_at IS NULL;
-- Resend's events name the email by its provider id (#546 suppression).
CREATE INDEX crm_email_optins_provider ON crm_email_optins (provider_message_id) WHERE provider_message_id IS NOT NULL;

-- Two new consent sources: the confirmed link (email_confirm) and "Berhenti terima promo email" in Poin
-- saya (poin_saya), kept apart from an unsubscribe link so Studio and reports name it right.
-- The wider checks are added NOT VALID, as in 0047 and 0073: no scan of these tables while the ACCESS
-- EXCLUSIVE lock of this migration's transaction is held. 0102 validates them in a transaction of its own,
-- under the weaker lock VALIDATE takes. The new lists hold every old value, so every existing row passes.
ALTER TABLE crm_consents DROP CONSTRAINT crm_consents_source_check;
ALTER TABLE crm_consents ADD CONSTRAINT crm_consents_source_check
  CHECK (source IN ('checkout','kiosk','counter','studio','unsubscribe','import','email_confirm','poin_saya')) NOT VALID;

-- The same stop, logged like the other ways to unsubscribe.
ALTER TABLE crm_unsubscribe_log DROP CONSTRAINT crm_unsubscribe_log_via_check;
ALTER TABLE crm_unsubscribe_log ADD CONSTRAINT crm_unsubscribe_log_via_check
  CHECK (via IN ('one_click','page','complaint','poin_saya')) NOT VALID;
