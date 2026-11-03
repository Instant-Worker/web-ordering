-- Kirim promo can go by "WhatsApp dan email" in one send (#540, ADR-086). template_id stays the
-- WhatsApp text; email_template_id is the same style's email text, set only on such a send. A promo
-- with no email_template_id goes by template_id's own channel, as every promo did before. Existing
-- promos keep NULL, so nothing changes for them.
ALTER TABLE crm_campaigns
  ADD COLUMN email_template_id uuid,
  ADD CONSTRAINT crm_campaigns_email_template_fk
    FOREIGN KEY (merchant_id, email_template_id) REFERENCES crm_message_templates(merchant_id, id),
  ADD CONSTRAINT crm_campaigns_email_template_differs CHECK (email_template_id IS NULL OR email_template_id <> template_id);
