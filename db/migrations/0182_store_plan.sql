-- The plan of a store (AGT-00, ADR-120, owner: Silver is free, Emas is Rp199.000 per store per month and carries the agent).
-- Only a platform admin sets it; there is no self-serve billing yet. Every store starts on Silver, so no existing merchant
-- gains or loses anything except the agent, which stays off until a store is moved to Emas (or AGENT_MERCHANT_SLUGS names the merchant).
ALTER TABLE stores ADD COLUMN plan text NOT NULL DEFAULT 'silver' CHECK (plan IN ('silver', 'emas'));
