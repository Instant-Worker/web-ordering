-- Who has written to a Servana WhatsApp number first (ADR-071 amendment). OpenWA drives WhatsApp Web on an
-- ordinary account, so a promo to a number that never wrote to us is the fastest way to a ban. A promo goes
-- only to a number that wrote within the last 90 days. Per phone, not per merchant, like crm_whatsapp_senders:
-- the sender is one number and the row holds no merchant or message data.
CREATE TABLE crm_whatsapp_contacts (
  phone           text PRIMARY KEY CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  last_inbound_at timestamptz NOT NULL
);

-- Numbers that already wrote and are still on file (events are pruned after 90 days, ADR-065).
INSERT INTO crm_whatsapp_contacts (phone, last_inbound_at)
SELECT from_phone, max(received_at)
FROM whatsapp_inbound_events
WHERE from_phone IS NOT NULL
  AND outcome NOT IN ('other_channel', 'not_customer', 'unrecognised', 'ignored', 'rate_limited', 'stale')
GROUP BY from_phone;
