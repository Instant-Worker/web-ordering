-- Inbound WhatsApp messages can also come from a self-hosted OpenWA gateway (ADR-073, #530).
ALTER TABLE whatsapp_inbound_events DROP CONSTRAINT whatsapp_inbound_events_provider_check;
ALTER TABLE whatsapp_inbound_events ADD CONSTRAINT whatsapp_inbound_events_provider_check CHECK (provider IN ('qontak', 'openwa'));
