-- Guest page layout (#107): what a merchant or store link opens first, and an optional link back to the
-- merchant's own site. Merchant default with a per-store override, like every ordering setting.
-- 'menu' is what every link did before, so existing merchants see no change. Table QR links ignore it.
-- effective_store_settings is left alone: the app reads these two with its own coalesce, so this file
-- does not collide with another migration that appends columns to that view.
-- back_url follows the app's rule (src/lib/ordering/back-link.ts) as far as a pattern can: lower-case
-- https, a host with a dot, no login, an optional numeric port, no whitespace. The app still re-checks
-- on read, for what a pattern cannot judge (a port out of range, a host the URL parser refuses).
ALTER TABLE merchant_settings
  ADD COLUMN guest_landing text NOT NULL DEFAULT 'menu' CHECK (guest_landing IN ('menu','welcome')),
  ADD COLUMN back_url text CHECK (back_url IS NULL OR (char_length(back_url) <= 300 AND back_url ~ '^https://[^/?#@:\s]*\.[^/?#@:\s]*(:[0-9]+)?([/?#]\S*)?$'));

ALTER TABLE store_settings
  ADD COLUMN guest_landing text CHECK (guest_landing IN ('menu','welcome')),
  ADD COLUMN back_url text CHECK (back_url IS NULL OR (char_length(back_url) <= 300 AND back_url ~ '^https://[^/?#@:\s]*\.[^/?#@:\s]*(:[0-9]+)?([/?#]\S*)?$'));
