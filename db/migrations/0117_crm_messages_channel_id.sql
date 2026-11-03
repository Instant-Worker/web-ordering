-- The WhatsApp channel (the sending number) a CRM message was handed to (ADR-091, #745 part b). The
-- sender picker writes it when it chooses; NULL means a row from before this or one never sent, and is
-- read as the shared Servana number. A plain uuid with no foreign key, like merchant_id elsewhere in
-- the CRM tables. The index serves the shared number's turn order (who sent last) and BERHENTI's
-- 30-day look-back (part c).
ALTER TABLE crm_messages ADD COLUMN channel_id uuid;
CREATE INDEX crm_messages_channel_sent ON crm_messages (channel_id, merchant_id, sent_at);
