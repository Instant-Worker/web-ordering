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
  sent_at        timestamptz,
  provider_message_id text CHECK (length(provider_message_id) <= 200),
  confirmed_at   timestamptz,
  replaced_at    timestamptz,
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id)
);
CREATE INDEX crm_email_optins_customer ON crm_email_optins (merchant_id, customer_id, requested_at DESC);
CREATE INDEX crm_email_optins_address ON crm_email_optins (merchant_id, address, requested_at DESC);

-- The consent a confirmed link records.
ALTER TABLE crm_consents DROP CONSTRAINT crm_consents_source_check;
ALTER TABLE crm_consents ADD CONSTRAINT crm_consents_source_check
  CHECK (source IN ('checkout','kiosk','counter','studio','unsubscribe','import','email_confirm'));

-- "Berhenti terima promo email" in Poin saya, logged like the other ways to unsubscribe.
ALTER TABLE crm_unsubscribe_log DROP CONSTRAINT crm_unsubscribe_log_via_check;
ALTER TABLE crm_unsubscribe_log ADD CONSTRAINT crm_unsubscribe_log_via_check
  CHECK (via IN ('one_click','page','complaint','poin_saya'));
