-- Guest-facing CRM and real message providers (ADR-035).
--
-- 1. A guest proves a phone number with a code sent by WhatsApp (crm_phone_otps) and gets a guest
--    session in Servana Order (crm_guest_sessions). Only hashes of the code and the session token are
--    stored.
-- 2. A CRM voucher used at checkout is an order_discounts row that points at its redemption. The
--    redemption lives in CRM, so the column is a plain uuid without a foreign key (ADR-019).
-- 3. crm_messages keeps the variables a template was filled with, so a WhatsApp template can be sent
--    with them as parameters, and the redacted request and response of the last send attempt.
-- 4. crm_programs.saved_at records when staff last saved the programme in Studio. CRM creates the
--    row with defaults on its own (first relayed order, first CRM page), so only saved_at tells that
--    the merchant set up points; guest pages offer them only then.
-- 5. A WhatsApp template can list, in order, the variables that fill a provider template's numbered
--    body parameters (Qontak), and a sent message records when its delivery status was last asked
--    for, so the minute tick polls with backoff.
--
-- Nothing here depends on another migration after 0023, and every change adds columns, tables or a
-- wider CHECK, so the version still serving traffic keeps working while it applies (ADR-031).

---------------------------------------------------------------- Phone codes
CREATE TABLE crm_phone_otps (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id         uuid NOT NULL,
  phone               text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  code_hash           text NOT NULL,                 -- sha256 of id, phone and code
  attempts            int  NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at          timestamptz NOT NULL,
  consumed_at         timestamptz,                   -- the right code was entered, or a newer code replaced this one
  sent_at             timestamptz,
  provider_message_id text,
  provider_log        jsonb,                         -- redacted request and response; never holds the code
  error               text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_phone_otps_phone ON crm_phone_otps (merchant_id, phone, created_at DESC);
CREATE INDEX crm_phone_otps_expiry ON crm_phone_otps (expires_at);

---------------------------------------------------------------- Guest sessions
-- A browser that typed (and, when the programme asks, verified) a phone number. The member is looked
-- up by the phone on every request, so a merge or an erasure is followed.
CREATE TABLE crm_guest_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid NOT NULL,
  phone        text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  token_hash   text NOT NULL UNIQUE,
  verified_at  timestamptz,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_guest_sessions_phone ON crm_guest_sessions (merchant_id, phone);
CREATE INDEX crm_guest_sessions_expiry ON crm_guest_sessions (expires_at);

---------------------------------------------------------------- Vouchers on orders
ALTER TABLE order_discounts ADD COLUMN crm_voucher_redemption_id uuid;
ALTER TABLE order_discounts DROP CONSTRAINT order_discounts_check1;
ALTER TABLE order_discounts ADD CONSTRAINT order_discounts_source_check
  CHECK (promotion_id IS NOT NULL OR applied_by IS NOT NULL OR crm_voucher_redemption_id IS NOT NULL);
CREATE UNIQUE INDEX order_discounts_crm_redemption_uq ON order_discounts (crm_voucher_redemption_id)
  WHERE crm_voucher_redemption_id IS NOT NULL;

---------------------------------------------------------------- Message provider records
ALTER TABLE crm_messages
  ADD COLUMN variables         jsonb,
  ADD COLUMN provider_log      jsonb,
  ADD COLUMN status_checked_at timestamptz,
  ADD COLUMN status_checks     integer NOT NULL DEFAULT 0;
-- Sent WhatsApp messages whose delivery status may still change, oldest check first.
CREATE INDEX crm_messages_status_sync ON crm_messages ((coalesce(status_checked_at, sent_at)))
  WHERE status IN ('sent', 'delivered') AND provider_message_id IS NOT NULL;

ALTER TABLE crm_message_templates
  ADD COLUMN provider_variables text[];

---------------------------------------------------------------- Programme set up by the merchant
ALTER TABLE crm_programs ADD COLUMN saved_at timestamptz;
