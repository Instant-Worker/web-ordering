-- Daily summary to the owner's WhatsApp (ADR-054, issue #153). One message per merchant and business
-- date, built once and sent to staff numbers that agreed to receive it. Only new tables, so the previous
-- app version keeps serving while this applies.

CREATE TABLE owner_summary_settings (
  merchant_id uuid PRIMARY KEY REFERENCES merchants(id),
  enabled     boolean NOT NULL DEFAULT false,
  -- Local time at the merchant's stores; before 12:00 means the morning after. NULL = 30 minutes after
  -- the last store closes that day (store_hours), else 22:00.
  send_time   time CHECK (send_time IS NULL OR (extract(minute FROM send_time)::int % 15 = 0 AND extract(second FROM send_time) = 0)),
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, updated_by) REFERENCES memberships (merchant_id, id)
);

-- Staff numbers typed in Studio. A number gets summaries only after its owner accepted the
-- confirmation message (status 'active').
CREATE TABLE owner_summary_recipients (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL REFERENCES merchants(id),
  name               text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  phone              text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'declined')),
  -- sha256 of the one-time confirmation link's token; cleared once used.
  consent_token_hash text UNIQUE,
  consent_expires_at timestamptz,
  answered_at        timestamptz,
  added_by           uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  removed_at         timestamptz,
  UNIQUE (merchant_id, id),
  FOREIGN KEY (merchant_id, added_by) REFERENCES memberships (merchant_id, id)
);
CREATE UNIQUE INDEX owner_summary_recipients_phone_uq ON owner_summary_recipients (merchant_id, phone) WHERE removed_at IS NULL;

-- The message as built for one business date: header and six lines, kept so Studio shows exactly
-- what went out even when WhatsApp is not connected.
CREATE TABLE owner_summaries (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid NOT NULL REFERENCES merchants(id),
  business_date date NOT NULL,
  header        text NOT NULL,
  lines         jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  body          text NOT NULL CHECK (char_length(body) <= 1024),
  built_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, business_date),
  UNIQUE (merchant_id, id)
);

-- Outbox. idempotency_key is summary:<date>:<recipient>, consent:<recipient>:<n> or sample:<nonce>, so
-- a retried tick or a double click never makes a second row, and the row id is what the provider gets.
CREATE TABLE owner_summary_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id         uuid NOT NULL REFERENCES merchants(id),
  recipient_id        uuid NOT NULL,
  summary_id          uuid,
  kind                text NOT NULL CHECK (kind IN ('summary', 'consent', 'sample')),
  idempotency_key     text NOT NULL,
  to_phone            text NOT NULL,
  body                text NOT NULL,
  variables           jsonb NOT NULL,
  status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  attempts            int NOT NULL DEFAULT 0,
  send_after          timestamptz NOT NULL DEFAULT now(),
  error               text,
  -- 'fake' marks a message the development fake took: it never left the server.
  sent_mode           text CHECK (sent_mode IN ('live', 'fake')),
  provider_message_id text,
  provider_log        jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz,
  UNIQUE (merchant_id, idempotency_key),
  FOREIGN KEY (merchant_id, recipient_id) REFERENCES owner_summary_recipients (merchant_id, id),
  FOREIGN KEY (merchant_id, summary_id) REFERENCES owner_summaries (merchant_id, id)
);
CREATE INDEX owner_summary_messages_due ON owner_summary_messages (send_after) WHERE status = 'queued';
CREATE INDEX owner_summary_messages_merchant ON owner_summary_messages (merchant_id, created_at DESC);
