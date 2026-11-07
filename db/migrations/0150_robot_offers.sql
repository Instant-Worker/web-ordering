-- Kak Servi offer engine v1 (ROB-05a, ADR-107). Each way of offering has its own switch and its own log.

-- The ways a merchant switched off. Empty means every way the level allows is on. Nothing offers while the level is 'off'.
ALTER TABLE robot_settings
  ADD COLUMN offer_ways_off text[] NOT NULL DEFAULT '{}'
  CHECK (offer_ways_off <@ ARRAY['complement', 'together', 'bundle', 'upsize', 'threshold', 'headcount', 'favourite', 'context']::text[]);

-- One row per thing that happened to an offer: it was shown, accepted, declined with "tidak", or marked "tidak pas".
-- `offer_id` ties the rows of one offer together. `subject_hash` is a keyed hash of the web session or the phone
-- number, never the raw value. No guest text is stored (ROB-08 R4).
CREATE TABLE robot_offer_log (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id      uuid        NOT NULL,
  merchant_id   uuid        NOT NULL REFERENCES merchants(id),
  store_id      uuid        NOT NULL REFERENCES stores(id),
  way           text        NOT NULL CHECK (way IN ('complement', 'together', 'bundle', 'upsize', 'threshold', 'headcount', 'favourite', 'context')),
  dish_id       uuid        NOT NULL,
  channel       text        NOT NULL CHECK (channel IN ('web', 'wa')),
  subject_hash  text        NOT NULL CHECK (char_length(subject_hash) = 64),
  event         text        NOT NULL CHECK (event IN ('shown', 'accepted', 'declined', 'not_fit')),
  price_rupiah  integer     NOT NULL CHECK (price_rupiah >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (offer_id, event)
);

CREATE INDEX robot_offer_log_store_idx ON robot_offer_log (merchant_id, store_id, created_at DESC);
