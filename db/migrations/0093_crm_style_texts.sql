-- Editable message texts (#539, ADR-069 as amended). A style can now have a WhatsApp row and an
-- email row for the same merchant, so the style index takes the channel. body_edited_at marks a text
-- the merchant wrote in Studio: such a row keeps its words when the catalogue's default changes, and
-- "Kembalikan ke teks awal" clears it. Rows without it read the current default (the DEFAULTS rule).
-- Additive for the previous app version except its ON CONFLICT target, which names the old index:
-- the deploy runs this before the new app starts (ADR-031).
ALTER TABLE crm_message_templates ADD COLUMN body_edited_at timestamptz;
CREATE UNIQUE INDEX crm_message_templates_style_channel_uq ON crm_message_templates (merchant_id, channel, style_key) WHERE style_key IS NOT NULL;
DROP INDEX crm_message_templates_style_uq;
