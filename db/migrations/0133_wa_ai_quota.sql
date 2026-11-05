-- Order by WhatsApp, part c (ADR-090, #764): the model reader's monthly quota and its switch.
-- Nothing is on in production: `wa_order_settings.enabled` is false for every merchant, Studio has no screen to
-- set it before part d, and the model reader needs `AI_ORDER_MODEL`, which production does not set.

-- The merchant's own switch for the model reader inside an order chat. Off: free text goes to staff, as with no model.
ALTER TABLE wa_order_settings ADD COLUMN ai_enabled boolean NOT NULL DEFAULT true;

-- One reply charged to the quota is one inbound message. `ai_charged_at` makes the charge once per message: a
-- message read again after a crash is not charged twice, and a failed model call gives the charge back once.
ALTER TABLE wa_order_messages ADD COLUMN ai_charged_at timestamptz;
-- The quota period the charge was counted in, so a refund goes back to that period and to no other.
ALTER TABLE wa_order_messages ADD COLUMN ai_charged_period date;

-- One row per merchant. `period_start` is the first day of the month in Asia/Jakarta (a date, so the Jakarta
-- month does not depend on the server's zone). The first use in a later month resets `used` and `warned_at`;
-- leftover is not carried over. `reset_seq` counts the admin resets, so the 80 percent notice opens again after one.
CREATE TABLE wa_ai_quota (
  merchant_id  uuid        PRIMARY KEY REFERENCES merchants(id),
  period_start date        NOT NULL,
  quota        integer     NOT NULL DEFAULT 5000 CHECK (quota >= 0),
  used         integer     NOT NULL DEFAULT 0 CHECK (used >= 0),
  warned_at    timestamptz,
  reset_seq    integer     NOT NULL DEFAULT 0 CHECK (reset_seq >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- What happened to a quota: a new month, the 80 percent notice, running out, a reset by a Servana admin (part d).
-- No guest text and no number. One of each kind per merchant, month and reset.
CREATE TABLE wa_ai_quota_events (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid        NOT NULL REFERENCES merchants(id),
  kind         text        NOT NULL CHECK (kind IN ('month_roll', 'warn80', 'exhausted', 'admin_reset')),
  period_start date        NOT NULL,
  reset_seq    integer     NOT NULL DEFAULT 0,
  used         integer     NOT NULL,
  quota        integer     NOT NULL,
  actor_id     uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX wa_ai_quota_events_once ON wa_ai_quota_events (merchant_id, period_start, reset_seq, kind) WHERE kind <> 'admin_reset';
CREATE INDEX wa_ai_quota_events_merchant ON wa_ai_quota_events (merchant_id, created_at DESC);
