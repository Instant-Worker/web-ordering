-- WhatsApp channels (ADR-091, #745 part a): one row per sending number. Until now the one number came
-- from the environment (OPENWA_SESSION_ID); the inbound router and, later, the sender picker key on a
-- channel instead. merchant_id NULL is the shared Servana number. The row holds no secret: the OpenWA
-- base URL and API key stay in the environment. 0115 validates the wider outcome check below.

CREATE TABLE whatsapp_channels (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL: the Servana number shared by every merchant.
  merchant_id      uuid REFERENCES merchants(id),
  provider         text NOT NULL DEFAULT 'openwa' CHECK (provider IN ('openwa')),
  session_id       text NOT NULL UNIQUE CHECK (length(session_id) BETWEEN 1 AND 200),
  -- E.164, NULL until the session has been scanned.
  phone            text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  -- 'blocked' is treated like 'disconnected' by the sender picker.
  state            text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'connected', 'disconnected', 'blocked')),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX whatsapp_channels_merchant ON whatsapp_channels (merchant_id) WHERE merchant_id IS NOT NULL;
-- One number, one channel (R-WA-16): a number is not on two live channels at once.
CREATE UNIQUE INDEX whatsapp_channels_live_phone ON whatsapp_channels (phone) WHERE phone IS NOT NULL AND state IN ('pending', 'connected');

-- The channel a message reached (NULL on rows from before this), and how it was answered, without the
-- reply's text or any code (the audit of ADR-091).
ALTER TABLE whatsapp_inbound_events
  ADD COLUMN channel_id   uuid REFERENCES whatsapp_channels(id),
  ADD COLUMN reply_key    text CHECK (length(reply_key) BETWEEN 1 AND 40),
  ADD COLUMN reply_status text CHECK (reply_status IN ('sent', 'failed', 'no_sender', 'capped'));

-- New outcomes: stale and rate_limited are born in this part, the rest in the parts after it. NOT VALID
-- as in 0101; 0115 validates it.
ALTER TABLE whatsapp_inbound_events DROP CONSTRAINT whatsapp_inbound_events_outcome_check;
ALTER TABLE whatsapp_inbound_events ADD CONSTRAINT whatsapp_inbound_events_outcome_check
  CHECK (outcome IN ('activated', 'promo_stopped', 'not_keyword', 'not_locked', 'ambiguous', 'unknown_merchant', 'other_channel', 'not_customer', 'unrecognised',
                     'rate_limited', 'stale', 'ignored', 'keyword_answered', 'consent_recorded', 'switch_off')) NOT VALID;
