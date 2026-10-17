-- Guest contact details are optional unless a store asks for them (#164, ADR-018 amendment).
-- "Wajib isi nama" and "Wajib isi nomor HP" were on by default but never enforced. Placement now
-- enforces them (away from a table QR only), so the name becomes optional by default and for every
-- merchant, and the phone for every merchant where no other setting needs it: nothing changes for
-- their guests today.
-- The phone stays required where another setting needs it (ADR-018's cross-setting rules), on the
-- merchant or on any of its stores that follows the merchant's phone setting: verification codes, a
-- WhatsApp receipt, or no guest checkout. Its column default stays true because the receipt default
-- is WhatsApp, which needs it.
-- Explicit store overrides (store_settings) are left as the store set them.
-- Idempotent: running it again changes nothing. Additive for the previous app version, which ignores both.

ALTER TABLE merchant_settings
  ALTER COLUMN require_name SET DEFAULT false;

UPDATE merchant_settings
SET require_name = false
WHERE require_name;

UPDATE merchant_settings m
SET require_phone = false
WHERE m.require_phone
  AND NOT m.require_otp
  AND m.receipt_channel <> 'whatsapp'
  AND m.allow_guest
  AND NOT EXISTS (
    SELECT 1
    FROM stores s
    JOIN store_settings ss ON ss.store_id = s.id
    WHERE s.merchant_id = m.merchant_id
      AND ss.require_phone IS NULL
      AND (ss.require_otp IS TRUE OR ss.receipt_channel = 'whatsapp' OR ss.allow_guest IS FALSE)
  );
