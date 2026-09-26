-- Counts actions that must not run unbounded: sign-ups per IP address and AI calls per merchant.
-- Rows older than a day are useless; the application deletes them as it goes.
CREATE TABLE rate_events (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL,          -- 'signup_ip', 'ai_merchant'
  subject     text NOT NULL,          -- the IP address or the merchant id
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rate_events_lookup ON rate_events (kind, subject, occurred_at DESC);
