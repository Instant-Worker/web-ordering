-- Queue screens (ORD2-13c, ADR-104): one row per screen paired to a store. Only the SHA-256 of the screen's token is kept;
-- the token is shown once in Studio, inside the screen's link. A revoked or rotated token stops working at once.
CREATE TABLE queue_display_screens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid NOT NULL REFERENCES merchants(id),
  store_id     uuid NOT NULL REFERENCES stores(id),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  token_hash   text NOT NULL UNIQUE,
  created_by   uuid REFERENCES memberships(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  rotated_at   timestamptz,
  revoked_at   timestamptz,
  last_seen_at timestamptz
);
CREATE INDEX queue_display_screens_store ON queue_display_screens (store_id) WHERE revoked_at IS NULL;
