-- OpenWA anti-ban guards (ADR-071, #402). One WhatsApp number sends for every merchant on this
-- deployment, so the guards count per number (the OpenWA session), not per merchant. The row holds
-- counters only: no merchant, customer or message data.
CREATE TABLE crm_whatsapp_senders (
  sender_key        text PRIMARY KEY CHECK (length(sender_key) BETWEEN 1 AND 200),
  -- The local day of the number's first promo; the warm-up weeks count from it.
  first_promo_on    date,
  -- The local day promo_count counts, and how many promos were taken that day (a failed one counts:
  -- it may have reached WhatsApp).
  promo_day         date,
  promo_count       integer NOT NULL DEFAULT 0 CHECK (promo_count >= 0),
  -- The earliest time the next promo may be taken: the last one plus a random 30–90 s.
  next_promo_at     timestamptz,
  -- Every WhatsApp send in the current hour, and how many failed, for the failure-rate pause.
  window_started_at timestamptz,
  window_attempts   integer NOT NULL DEFAULT 0 CHECK (window_attempts >= 0),
  window_failures   integer NOT NULL DEFAULT 0 CHECK (window_failures >= 0 AND window_failures <= window_attempts),
  -- Promos wait until paused_until; receipts and codes keep going. After a pause they start again
  -- only once OpenWA says the session is connected. A second pause on the same Jakarta day
  -- ('repeated') holds promos until the next day.
  paused_at         timestamptz,
  paused_until      timestamptz,
  paused_reason     text CHECK (paused_reason IN ('failure_rate', 'session_down', 'repeated')),
  pause_day         date,
  pauses_today      integer NOT NULL DEFAULT 0 CHECK (pauses_today >= 0),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((paused_until IS NULL) = (paused_reason IS NULL))
);

-- A BERHENTI reply withdraws promo consent (ADR-071). Its event row is the record of how it was asked.
ALTER TABLE whatsapp_inbound_events DROP CONSTRAINT whatsapp_inbound_events_outcome_check;
ALTER TABLE whatsapp_inbound_events ADD CONSTRAINT whatsapp_inbound_events_outcome_check
  CHECK (outcome IN ('activated', 'promo_stopped', 'not_keyword', 'not_locked', 'ambiguous', 'unknown_merchant', 'other_channel', 'not_customer', 'unrecognised'));
