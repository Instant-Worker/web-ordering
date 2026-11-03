-- An inbound message is the same message only on the same channel (ADR-091, #745 part b; QA F4 on #761,
-- assumption A5): two sessions may reuse one provider id, and the second must not be answered as a
-- duplicate. Rows with no channel (a session that is not ours) share one slot, as before.
--
-- Rollout (review of #769): the previous image inserts with ON CONFLICT (provider, provider_message_id),
-- which needs the two-column constraint, so the constraint cannot go while that image still serves. The
-- runner applies a file in one transaction, so the new index and the drop land together and the window is
-- the start of the new container, where a failed insert answers 500 and OpenWA redelivers. Putting the
-- DROP in a later migration would not shorten it (ADR-031 applies every pending file at the same start);
-- only a second release would, and until then a reused id on another session would still be answered
-- as a duplicate, which is the bug being fixed.
CREATE UNIQUE INDEX whatsapp_inbound_events_dedupe
  ON whatsapp_inbound_events (provider, provider_message_id, (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid)));
ALTER TABLE whatsapp_inbound_events DROP CONSTRAINT whatsapp_inbound_events_provider_provider_message_id_key;
