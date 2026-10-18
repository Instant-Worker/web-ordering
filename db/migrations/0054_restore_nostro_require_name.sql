-- Restores "Wajib isi nama" for Nostro Cafe (owner decision, 2026-10-17).
-- 0053 turned require_name off for every merchant to change the default. Nostro's guests had always
-- been asked for their name, so for them it was a visible change, not a new default (principle D9).
-- The column default stays false for new merchants. Store overrides (store_settings) are untouched.
-- Idempotent: running it again changes nothing. A database without nostro-cafe is unaffected.

UPDATE merchant_settings ms
SET require_name = true
FROM merchants m
WHERE m.id = ms.merchant_id
  AND m.slug = 'nostro-cafe'
  AND NOT ms.require_name;
