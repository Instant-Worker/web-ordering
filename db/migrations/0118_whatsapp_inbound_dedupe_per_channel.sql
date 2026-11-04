-- An inbound message is the same message only on the same channel (ADR-091, #745 part b; QA F4 on #761,
-- assumption A5): two sessions may reuse one provider id. Rows with no channel (a session that is not
-- ours) share one slot, as before.
--
-- Expand only (review of #769, ADR-031). The previous image inserts with ON CONFLICT (provider,
-- provider_message_id), which needs the two-column constraint, so that constraint stays here and the
-- previous image keeps working while it still serves. The new code uses ON CONFLICT DO NOTHING without a
-- target, which holds with the constraint present or gone. The DROP of
-- whatsapp_inbound_events_provider_provider_message_id_key is a separate small PR after this release is
-- deployed (issue linked from ADR-091); until then a provider id reused on another session is still
-- answered as a duplicate, which is the safe side.
CREATE UNIQUE INDEX whatsapp_inbound_events_dedupe
  ON whatsapp_inbound_events (provider, provider_message_id, (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid)));
