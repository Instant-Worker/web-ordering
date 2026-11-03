-- A guest whose data was erased must not come back as a profile when the same number orders again (#624).
-- eraseCustomer leaves one row per erased phone: only a salted HMAC of the number (HMAC-SHA256 with a
-- server secret, not a plain hash, because Indonesian numbers are few enough to enumerate), the merchant
-- and the time. identifyCustomer refuses to create a profile for a number that has a row here, and the
-- order still counts in sales reports without an owner. Scoped by merchant: another merchant's customer
-- with the same number is not affected. Additive: the previous app version ignores the table.

CREATE TABLE crm_erased_identities (
  merchant_id uuid        NOT NULL REFERENCES merchants(id),
  kind        text        NOT NULL CHECK (kind IN ('phone')),
  value_hash  text        NOT NULL CHECK (value_hash ~ '^[0-9a-f]{64}$'),
  erased_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, kind, value_hash)
);
