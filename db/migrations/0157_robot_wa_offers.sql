-- Kak Servi in the WhatsApp order chat (ROB-05g, ADR-107).

-- The merchant's switch. Off by default: today's WhatsApp texts stay exactly as they are until the merchant turns it on.
-- On, the greeting names the assistant (robot_settings.display_name) and the offer engine may add one offer under an order summary.
ALTER TABLE robot_settings ADD COLUMN wa_enabled boolean NOT NULL DEFAULT false;

-- The offer under the last summary the guest was sent, which YA applies and TIDAK declines. Set by the server only, and cleared by the
-- guest's next message of any other kind. Holds the offer's id, the draft version it was shown for and the typed action to apply; no guest text.
ALTER TABLE wa_order_conversations ADD COLUMN pending_offer jsonb;
