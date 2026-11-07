-- Kak Servi on the web (ROB-02b, ADR-107): the web has its own monthly pool per merchant, apart from the WhatsApp
-- pool in wa_ai_quota (owner, 7 Nov 2026). The per-branch count and optional cap for channel 'web' already fit
-- robot_quota_store (0146). `period_start` is the first day of the Asia/Jakarta month the count belongs to; the first
-- charge of a later month starts it again at 1. 5,000 is the ADR-107 default (assumption); a Servana admin sets it.
CREATE TABLE robot_web_quota (
  merchant_id  uuid        PRIMARY KEY REFERENCES merchants(id),
  period_start date        NOT NULL,
  quota        integer     NOT NULL DEFAULT 5000 CHECK (quota >= 0),
  used         integer     NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
