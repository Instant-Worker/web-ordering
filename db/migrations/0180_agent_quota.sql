-- Servana Agentic (AGT-00, ADR-116): a monthly question pool per merchant per persona, apart from the Kak Servi pools
-- (robot_web_quota 0149, wa_ai_quota). `period_start` is the first day of the Asia/Jakarta month the count belongs to;
-- the first charge of a later month starts it again at 1. 1,000 a month per persona is an assumption (the owner's
-- 5,000 default of 13 Nov 2026 is for Kak Servi); a Servana admin sets it. Additive: no existing table changes.
CREATE TABLE agent_quota (
  merchant_id  uuid        NOT NULL REFERENCES merchants(id),
  persona      text        NOT NULL CHECK (persona <> ''),
  period_start date        NOT NULL,
  quota        integer     NOT NULL DEFAULT 1000 CHECK (quota >= 0),
  used         integer     NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, persona)
);
