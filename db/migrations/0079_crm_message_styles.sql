-- Message styles (#400, ADR-069): each approved WhatsApp template the one-screen promo and the
-- automatic messages use has a fixed key from the catalogue in src/server/crm/styles.ts, such as
-- "promo.lapsed.santai". The technical admin enters its Qontak template id on the platform's WhatsApp
-- set-up page; the owner only picks a style. Templates staff wrote themselves keep NULL.
-- Additive only: the previous app version ignores the column.
ALTER TABLE crm_message_templates
  ADD COLUMN style_key text CHECK (style_key IS NULL OR style_key ~ '^[a-z_]{1,20}\.[a-z_]{1,30}\.[a-z_]{1,20}$');
CREATE UNIQUE INDEX crm_message_templates_style_uq ON crm_message_templates (merchant_id, style_key) WHERE style_key IS NOT NULL;
