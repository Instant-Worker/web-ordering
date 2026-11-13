-- A store can wear its own colours over its brand's (ADR-118). NULL means "the brand's colour", so every
-- existing store looks exactly as before. Each of the three can be set on its own.
ALTER TABLE stores
  ADD COLUMN brand_primary_color   text CHECK (brand_primary_color   IS NULL OR brand_primary_color   ~ '^#[0-9a-f]{6}$'),
  ADD COLUMN brand_secondary_color text CHECK (brand_secondary_color IS NULL OR brand_secondary_color ~ '^#[0-9a-f]{6}$'),
  ADD COLUMN brand_accent_color    text CHECK (brand_accent_color    IS NULL OR brand_accent_color    ~ '^#[0-9a-f]{6}$');

-- New brands start from Laut Hijau, the default palette (src/lib/brand/palette.ts). Saved brands keep their colours.
ALTER TABLE merchant_brand
  ALTER COLUMN primary_color SET DEFAULT '#0b6477',
  ALTER COLUMN secondary_color SET DEFAULT '#213a57',
  ALTER COLUMN accent_color SET DEFAULT '#45dfb1';
ALTER TABLE brands
  ALTER COLUMN primary_color SET DEFAULT '#0b6477',
  ALTER COLUMN secondary_color SET DEFAULT '#213a57',
  ALTER COLUMN accent_color SET DEFAULT '#45dfb1';
