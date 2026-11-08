-- Servana Kasir (KSR-11, ADR-110, issue #1144): a device is paired inside the app, after an account
-- signs in with email and password, and only if the account may manage devices.
--
-- A sign-in for pairing makes one short row here (10 minutes, one device). Only the SHA-256 of its token
-- is kept, like the device and cashier tokens. A refused sign-in (right password, no permission) is a row
-- too, without a token, so the attempt can be read back. Additive: nothing is dropped or rewritten, and
-- the app version before this one does not read the table.

CREATE TABLE counter_enrollments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  -- NULL only for a refused attempt.
  token_hash  text UNIQUE,
  status      text NOT NULL CHECK (status IN ('open', 'used', 'revoked', 'denied')),
  ip          text,
  user_agent  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  -- The Idempotency-Key of the call that made the device: the same key again, with the device token
  -- still unused, answers the same device with a new token (the first answer was lost).
  request_id  uuid,
  device_id   uuid REFERENCES ordering_devices(id),
  CHECK (status = 'denied' OR token_hash IS NOT NULL)
);
CREATE INDEX counter_enrollments_user ON counter_enrollments (user_id, created_at DESC);
