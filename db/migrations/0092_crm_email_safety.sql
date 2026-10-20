-- CRM email safety (#535, ADR-076): addresses email must not reach, Resend's webhook events, and the
-- record of every unsubscribe. CRM tables only, no foreign key to ordering tables (ADR-018).

-- An address that hard-bounced or complained at a merchant. Only a SHA-256 of the lowercased address
-- is kept: the list must outlive the customer's profile (an erased customer's address must stay
-- suppressed if it comes back), and a hash keeps it from being a list of addresses.
-- A hard bounce stops every email to the address; a complaint stops promos only.
CREATE TABLE crm_email_suppressions (
  id           bigserial PRIMARY KEY,
  merchant_id  uuid NOT NULL,
  address_hash text NOT NULL CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  reason       text NOT NULL CHECK (reason IN ('hard_bounce','complaint')),
  -- The webhook event that caused it.
  event_id     uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, address_hash, reason)
);

-- Resend's webhook calls with a valid signature. One row per Svix message id, so a resend changes
-- nothing (idempotency). The body is kept without the subject and free text, 90 days.
CREATE TABLE crm_email_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider            text NOT NULL CHECK (provider IN ('resend')),
  provider_event_id   text NOT NULL CHECK (length(provider_event_id) BETWEEN 1 AND 200),
  event_type          text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 100),
  provider_message_id text CHECK (length(provider_message_id) <= 200),
  payload             jsonb,
  outcome             text NOT NULL DEFAULT 'received'
                        CHECK (outcome IN ('received','delivered','suppressed','soft_bounce','unknown_message','ignored','unrecognised')),
  -- Known once the event matched a message we sent.
  merchant_id         uuid,
  message_id          uuid,
  received_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_event_id)
);
CREATE INDEX crm_email_events_received ON crm_email_events (received_at);
CREATE INDEX crm_email_events_merchant ON crm_email_events (merchant_id, received_at DESC) WHERE merchant_id IS NOT NULL;

-- Every unsubscribe, undo and complaint, whether it changed consent or not. Consent itself stays in
-- crm_consents (source 'unsubscribe'); this says how it was asked. No token or address is kept.
CREATE TABLE crm_unsubscribe_log (
  id          bigserial PRIMARY KEY,
  merchant_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  channel     text NOT NULL CHECK (channel IN ('whatsapp','email')),
  action      text NOT NULL CHECK (action IN ('withdraw','undo')),
  via         text NOT NULL CHECK (via IN ('one_click','page','complaint')),
  changed     boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id)
);
CREATE INDEX crm_unsubscribe_log_customer ON crm_unsubscribe_log (merchant_id, customer_id, created_at DESC);
