-- Order by WhatsApp, part b (ADR-090, #764): the conversation that leads to the draft of part a.
-- Four new tables and three changes to the draft. Nothing is on until a merchant's wa_order_settings.enabled
-- is true, and nothing in Studio sets it yet (part d), so production behaves as before this migration.

-- One row per merchant. `code_prefix` is the first half of the store code a guest sends ("PESAN NOSTRO-TEBET":
-- NOSTRO is the prefix, TEBET is stores.code). It is unique across merchants because the shared number reads it
-- to know whose store is meant. The switch and the tone are the merchant's; Studio gets the screen in part d, which also adds the AI switch, the default branch and the payment link switch.
CREATE TABLE wa_order_settings (
  merchant_id      uuid        PRIMARY KEY REFERENCES merchants(id),
  enabled          boolean     NOT NULL DEFAULT false,
  tone             text        NOT NULL DEFAULT 'santai' CHECK (tone IN ('santai', 'formal', 'english')),
  code_prefix      text        CHECK (code_prefix ~ '^[A-Z0-9]{2,20}$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX wa_order_settings_prefix ON wa_order_settings (code_prefix) WHERE code_prefix IS NOT NULL;

-- Who is told when a guest asks for staff, per branch. Empty: the owner-summary recipients are told instead.
CREATE TABLE wa_staff_contacts (
  merchant_id uuid        NOT NULL,
  store_id    uuid        NOT NULL,
  phone       text        NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, store_id, phone),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id)
);

-- One conversation per (number we were written on, guest). The merchant and branch are empty until a store
-- code has been read on the shared number. `awaiting` is the one question asked and not yet answered;
-- `pending_text` is the order text held while a required choice is asked (so the answer completes it).
CREATE TABLE wa_order_conversations (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id         uuid        NOT NULL REFERENCES whatsapp_channels(id),
  peer               text        NOT NULL CHECK (peer ~ '^\+[1-9][0-9]{7,14}$'),
  merchant_id        uuid,
  store_id           uuid,
  awaiting           text        CHECK (awaiting IN ('channel', 'name', 'choice', 'add')),
  order_channel      text        CHECK (order_channel IN ('takeaway', 'dine_in')),
  customer_name      text        CHECK (customer_name IS NULL OR length(customer_name) BETWEEN 1 AND 40),
  pending_text       text        CHECK (pending_text IS NULL OR length(pending_text) <= 500),
  agent_state        text        NOT NULL DEFAULT 'active' CHECK (agent_state IN ('active', 'needs_staff')),
  -- 'allergy' is not written yet: part b points an allergy question at STAF and hands nothing over; the value is kept for a later part.
  needs_staff_reason text        CHECK (needs_staff_reason IN ('guest', 'allergy', 'ai_off', 'unclear')),
  needs_staff_since  timestamptz,
  staff_notified_at  timestamptz,
  last_guest_snippet text        CHECK (last_guest_snippet IS NULL OR length(last_guest_snippet) <= 80),
  last_inbound_at    timestamptz NOT NULL,
  unclear_streak     integer     NOT NULL DEFAULT 0 CHECK (unclear_streak >= 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel_id, peer),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id),
  CHECK ((merchant_id IS NULL) = (store_id IS NULL)),
  CHECK ((agent_state = 'needs_staff') = (needs_staff_since IS NOT NULL))
);

-- The audit of the conversation and its work queue in one table. An 'in' row is a guest message waiting to
-- be read (queued, then done); an 'out' row is one answer waiting to be sent (queued, then sent). The number
-- is not here, only the conversation (R-WA-09). `body` of an 'in' row is the guest's text, emptied after 90
-- days; of an 'out' row it is our text, emptied once sent. (reply_to, seq) makes a retried job write each
-- answer once. `interpretation` is what the reader made of the text, without the text.
CREATE TABLE wa_order_messages (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid        NOT NULL REFERENCES wa_order_conversations(id) ON DELETE CASCADE,
  direction       text        NOT NULL CHECK (direction IN ('in', 'out')),
  status          text        NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'sent', 'failed', 'skipped')),
  body            text        CHECK (body IS NULL OR length(body) <= 2000),
  template_key    text,
  reply_to        uuid        REFERENCES wa_order_messages(id) ON DELETE CASCADE,
  seq             smallint,
  interpretation  jsonb,
  run_after       timestamptz NOT NULL,
  claimed_at      timestamptz,
  attempts        integer     NOT NULL DEFAULT 0,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,
  UNIQUE (reply_to, seq),
  CHECK ((direction = 'out') = (reply_to IS NOT NULL))
);
CREATE INDEX wa_order_messages_due ON wa_order_messages (direction, run_after) WHERE status IN ('queued', 'processing');
CREATE INDEX wa_order_messages_conversation ON wa_order_messages (conversation_id, created_at);

-- The draft knows the number it was written on, keeps the prices the guest last read (to say which one
-- changed), and may wait for the guest to choose between replacing and adding to an unpaid order
-- ('awaiting_choice'). The table is new and empty in production (part a made no draft there), so the
-- wider check is added and validated in one step, and the open-draft indexes are made again.
ALTER TABLE wa_order_drafts ADD COLUMN channel_id uuid REFERENCES whatsapp_channels(id);
ALTER TABLE wa_order_drafts ADD COLUMN shown_lines jsonb CHECK (shown_lines IS NULL OR jsonb_typeof(shown_lines) = 'array');
ALTER TABLE wa_order_drafts DROP CONSTRAINT wa_order_drafts_status_check;
ALTER TABLE wa_order_drafts ADD CONSTRAINT wa_order_drafts_status_check
  CHECK (status IN ('collecting', 'awaiting_choice', 'awaiting_confirm', 'placed', 'replaced', 'cancelled', 'expired'));
DROP INDEX wa_order_drafts_open;
DROP INDEX wa_order_drafts_expiry;
CREATE UNIQUE INDEX wa_order_drafts_open ON wa_order_drafts (merchant_id, store_id, peer) WHERE status IN ('collecting', 'awaiting_choice', 'awaiting_confirm');
CREATE INDEX wa_order_drafts_expiry ON wa_order_drafts (expires_at) WHERE status IN ('collecting', 'awaiting_choice', 'awaiting_confirm');
