-- An inbound message is the same message only on the same channel (ADR-091, #745 part b; QA F4 on #761,
-- assumption A5): two sessions may reuse one provider id, and the second must not be answered as a
-- duplicate. Rows with no channel (a session that is not ours) share one slot, as before.
ALTER TABLE whatsapp_inbound_events DROP CONSTRAINT whatsapp_inbound_events_provider_provider_message_id_key;
CREATE UNIQUE INDEX whatsapp_inbound_events_dedupe
  ON whatsapp_inbound_events (provider, provider_message_id, (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid)));
