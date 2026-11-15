-- The agent's two switches (AGT-11, ADR-120). The platform admin turns it off for a merchant centrally, the merchant turns
-- it off in Studio; it runs only when both are on (and the merchant has Emas or is named in AGENT_MERCHANT_SLUGS).
-- Both default to on, so no merchant changes behaviour when this lands.
ALTER TABLE merchants ADD COLUMN agent_admin_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE merchants ADD COLUMN agent_studio_enabled boolean NOT NULL DEFAULT true;
