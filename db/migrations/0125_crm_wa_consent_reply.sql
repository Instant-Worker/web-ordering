-- #745 part e: YA over WhatsApp (ADR-091).
-- 1. crm_messages.consent_ask: the struk that carries "Mau terima kabar dari {{cabang}}? Balas YA."
-- 2. crm_consents.channel_id and message_id: the number the YA came to and the struk it answered (no foreign key
--    across the CRM boundary, as crm_messages.channel_id). NULL for every older row.
-- 3. The consent source 'whatsapp_reply', and the two open-question kinds of the "which cabang?" step.
-- The wider checks are added NOT VALID as in 0101 and 0121; 0126 validates them.
ALTER TABLE crm_messages ADD COLUMN consent_ask boolean NOT NULL DEFAULT false;
CREATE INDEX crm_messages_consent_ask ON crm_messages (to_address, sent_at) WHERE consent_ask;

ALTER TABLE crm_consents ADD COLUMN channel_id uuid;
ALTER TABLE crm_consents ADD COLUMN message_id uuid;
ALTER TABLE crm_consents DROP CONSTRAINT crm_consents_source_check;
ALTER TABLE crm_consents ADD CONSTRAINT crm_consents_source_check
  CHECK (source IN ('checkout','kiosk','counter','studio','unsubscribe','import','email_confirm','poin_saya','whatsapp_reply')) NOT VALID;

ALTER TABLE whatsapp_chat_states DROP CONSTRAINT whatsapp_chat_states_kind_check;
ALTER TABLE whatsapp_chat_states ADD CONSTRAINT whatsapp_chat_states_kind_check
  CHECK (kind IN ('pick_merchant_points', 'pick_merchant_vouchers', 'pick_merchant_redeem', 'pick_reward', 'confirm_redeem', 'redeem_warned', 'consent_branch', 'consent_branch_retry')) NOT VALID;
