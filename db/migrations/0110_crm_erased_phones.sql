-- CRM: store salted hashes of erased phone numbers to prevent re-creation (Issue #624)
-- When a customer is erased, their phone number's salted hash is kept so identifyCustomer
-- can check it and refuse to create a new profile for that number.

CREATE TABLE crm_erased_phones (
  merchant_id    uuid NOT NULL,
  phone_hash     text NOT NULL,
  erased_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, phone_hash)
);

-- Index for fast lookup by phone_hash alone (for debugging/auditing across merchants)
CREATE INDEX crm_erased_phones_hash ON crm_erased_phones (phone_hash);
