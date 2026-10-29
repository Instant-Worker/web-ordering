-- Pesan otomatis can go by email (#540, ADR-084). send_by is how one automation reaches a customer:
--   whatsapp             WhatsApp only (every automation before this change);
--   email                email only, to a confirmed address with email promo consent;
--   whatsapp_then_email  WhatsApp first; email only when WhatsApp cannot reach the customer or fails.
-- An automation whose text is an email template keeps going by email.
ALTER TABLE crm_automations
  ADD COLUMN send_by text NOT NULL DEFAULT 'whatsapp'
    CHECK (send_by IN ('whatsapp', 'email', 'whatsapp_then_email'));

UPDATE crm_automations a
   SET send_by = 'email'
  FROM crm_message_templates t
 WHERE t.id = a.template_id AND t.merchant_id = a.merchant_id AND t.channel = 'email';

-- The channel a merchant's new automations start with. Only merchants created after this migration
-- get "WhatsApp dulu, lalu email" (PM CRM on #540); every merchant that exists now keeps WhatsApp. A
-- merchant with no row here is a new one, so the row lives and dies with its merchant (Hermes on #685).
CREATE TABLE crm_automation_defaults (
  merchant_id uuid PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  send_by     text NOT NULL CHECK (send_by IN ('whatsapp', 'email', 'whatsapp_then_email'))
);

INSERT INTO crm_automation_defaults (merchant_id, send_by)
SELECT id, 'whatsapp' FROM merchants;
