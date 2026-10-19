-- One-screen promos, the weekly promo cap, and undo until a message is claimed (#400, ADR-069).
-- Additive only: the previous app version ignores every new column.

-- At most one promo per customer per N days, across promos, ready suggestions and promo automations.
-- 0 switches the cap off. Every merchant, existing ones included, gets 7 by the PM CRM's written
-- decision (D9): "batas 1 promo per 7 hari per pelanggan berlaku untuk SEMUA merchant, termasuk yang
-- sudah ada. Ini perlindungan baru untuk tamu, bukan perubahan nilai bawaan pengaturan, dan merchant
-- bisa mengubahnya di pengaturan lanjutan. Belum ada toko yang aktif (owner, 19 Okt)."
ALTER TABLE crm_programs
  ADD COLUMN promo_cap_days int NOT NULL DEFAULT 7 CHECK (promo_cap_days BETWEEN 0 AND 90);

-- When the dispatcher took the message to send it. Until then staff may still withdraw it; after it,
-- never. NULL for every message the previous version claims, which is the old behaviour.
ALTER TABLE crm_messages ADD COLUMN claimed_at timestamptz;

-- A promo made from the one screen carries the key its form was opened with, so a double tap makes
-- one campaign. "Kirim lagi" points at the campaign it copies and keeps its control group by hashing
-- with the first send's seed.
ALTER TABLE crm_campaigns
  ADD COLUMN creation_key text CHECK (creation_key IS NULL OR length(creation_key) BETWEEN 8 AND 80),
  ADD COLUMN source_campaign_id uuid,
  ADD COLUMN holdout_seed uuid,
  ADD FOREIGN KEY (merchant_id, source_campaign_id) REFERENCES crm_campaigns (merchant_id, id);
CREATE UNIQUE INDEX crm_campaigns_creation_key_uq ON crm_campaigns (merchant_id, creation_key) WHERE creation_key IS NOT NULL;

-- A group or voucher made for one promo only; left out of the saved lists.
ALTER TABLE crm_segments ADD COLUMN is_one_off boolean NOT NULL DEFAULT false;
ALTER TABLE crm_voucher_programs ADD COLUMN is_one_off boolean NOT NULL DEFAULT false;

-- The cap looks up a customer's recent promos for every message it queues.
CREATE INDEX crm_messages_customer_promos ON crm_messages (merchant_id, customer_id, created_at DESC)
  WHERE purpose = 'marketing' AND status IN ('queued', 'sent', 'delivered', 'read');
