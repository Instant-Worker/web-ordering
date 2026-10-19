-- Inbound WhatsApp messages from the provider's webhook (ADR-065, #330). The daily summary reads one
-- keyword from them (AKTIFKAN RINGKASAN, ADR-054). WhatsApp runs once per deployment, not per merchant,
-- so an event belongs to a merchant only once it matched one of its recipients.
-- `webhook_events` cannot hold these: its integration_id is required and Qontak has no integrations row.
CREATE TABLE whatsapp_inbound_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider            text NOT NULL CHECK (provider IN ('qontak')),
  -- The provider's message id; a resend of the same message is the same row (idempotency).
  provider_message_id text NOT NULL CHECK (length(provider_message_id) BETWEEN 1 AND 200),
  from_phone          text CHECK (from_phone ~ '^\+[1-9][0-9]{7,14}$'),
  -- The body as received, secrets removed and any text other than the keyword masked. Kept 90 days;
  -- after that an activation keeps only its consent record: the columns below, without the body.
  payload             jsonb,
  outcome             text NOT NULL CHECK (outcome IN ('activated', 'not_keyword', 'not_locked', 'ambiguous', 'unknown_merchant', 'other_channel', 'not_customer', 'unrecognised')),
  merchant_id         uuid REFERENCES merchants(id),
  recipient_id        uuid,
  received_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_message_id),
  FOREIGN KEY (merchant_id, recipient_id) REFERENCES owner_summary_recipients (merchant_id, id),
  CHECK ((outcome = 'activated') = (recipient_id IS NOT NULL))
);
CREATE INDEX whatsapp_inbound_events_received ON whatsapp_inbound_events (received_at);
CREATE INDEX whatsapp_inbound_events_merchant ON whatsapp_inbound_events (merchant_id, received_at DESC) WHERE merchant_id IS NOT NULL;
