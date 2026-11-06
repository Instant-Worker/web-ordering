-- pruneWaOrderMessages (every minute tick) finds the messages old enough to have their text emptied. The two
-- indexes of 0131 do not serve it, so each tick read the whole table, which only grows (rows are kept, only the
-- text goes). This partial index holds just the rows that still have text and are finished, so it stays small.
CREATE INDEX wa_order_messages_prune ON wa_order_messages (created_at)
  WHERE body IS NOT NULL AND status IN ('done', 'sent', 'skipped', 'failed');

-- The same clean-up empties the snippet and the held order text of conversations the guest has left.
CREATE INDEX wa_order_conversations_prune ON wa_order_conversations (last_inbound_at)
  WHERE last_guest_snippet IS NOT NULL OR pending_text IS NOT NULL;
