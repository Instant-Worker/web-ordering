-- Servana Agentic memory (AGT-00, ADR-116, owner delegation 13 Nov 2026): what a person asked an agent, kept per merchant and per
-- member so a follow-up ("dan kemarin?") has its context. Never across merchants. `answer` holds the agent's words with every
-- figure replaced by "[angka]": a figure is fetched again from a tool each time and never kept as a fact. Rows older than
-- 90 days are deleted; the member can see and delete them ("Lupakan percakapan"). Additive: no existing table changes.
CREATE TABLE agent_memory (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid        NOT NULL REFERENCES merchants(id),
  membership_id uuid        NOT NULL,
  persona       text        NOT NULL CHECK (persona <> ''),
  question      text        NOT NULL CHECK (question <> ''),
  answer        text        NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, membership_id) REFERENCES memberships(merchant_id, id) ON DELETE CASCADE
);
CREATE INDEX agent_memory_member_idx ON agent_memory (merchant_id, membership_id, created_at DESC);
CREATE INDEX agent_memory_purge_idx ON agent_memory (merchant_id, created_at);
