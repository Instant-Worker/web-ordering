-- Contract step of 0118 (ADR-031, ADR-091, issue #775, Refs #745). 0118 added the per-channel unique index
-- whatsapp_inbound_events_dedupe and kept the old two-column constraint so the previous image could still
-- run ON CONFLICT (provider, provider_message_id). That image no longer serves, and the code inserts with
-- ON CONFLICT DO NOTHING without a target (inbound/router.ts), so the old constraint only makes a provider
-- id reused on another session look like a duplicate. IF EXISTS: safe to run twice and on a copy without it.
ALTER TABLE whatsapp_inbound_events DROP CONSTRAINT IF EXISTS whatsapp_inbound_events_provider_provider_message_id_key;
