-- Brand identity for Servana Order, Studio, Counter and receipts (ADR-023).
-- One row per merchant; a merchant without a row uses its own name and the neutral palette.

CREATE TABLE merchant_brand (
  merchant_id       uuid PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  -- NULL shows merchants.name.
  brand_name        text CHECK (brand_name IS NULL OR char_length(btrim(brand_name)) BETWEEN 1 AND 60),
  tagline           text CHECK (tagline IS NULL OR char_length(tagline) BETWEEN 1 AND 120),
  primary_color     text NOT NULL DEFAULT '#2f5d50' CHECK (primary_color ~ '^#[0-9a-f]{6}$'),
  secondary_color   text NOT NULL DEFAULT '#211c18' CHECK (secondary_color ~ '^#[0-9a-f]{6}$'),
  accent_color      text NOT NULL DEFAULT '#d89245' CHECK (accent_color ~ '^#[0-9a-f]{6}$'),
  display_font      text NOT NULL DEFAULT 'classic' CHECK (display_font IN ('classic', 'modern', 'warm', 'bold')),
  -- Wide logo for headers, square mark for icons, one-colour logo for thermal receipts.
  logo_url          text,
  logo_key          text,
  mark_url          text,
  mark_key          text,
  receipt_logo_url  text,
  receipt_logo_key  text,
  guest_salutation  text CHECK (guest_salutation IS NULL OR char_length(btrim(guest_salutation)) BETWEEN 1 AND 20),
  receipt_header    text CHECK (receipt_header IS NULL OR char_length(receipt_header) BETWEEN 1 AND 200),
  instagram         text CHECK (instagram IS NULL OR instagram ~ '^[A-Za-z0-9._]{1,30}$'),
  tiktok            text CHECK (tiktok IS NULL OR tiktok ~ '^[A-Za-z0-9._]{2,24}$'),
  whatsapp          text CHECK (whatsapp IS NULL OR whatsapp ~ '^62[0-9]{8,13}$'),
  website_url       text CHECK (website_url IS NULL OR (website_url ~ '^https://[^\s]+$' AND char_length(website_url) <= 200)),
  maps_url          text CHECK (maps_url IS NULL OR (maps_url ~ '^https://[^\s]+$' AND char_length(maps_url) <= 300)),
  -- 0 until the brand form is first saved; image changes do not move it.
  version           integer NOT NULL DEFAULT 0,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((logo_url IS NULL) = (logo_key IS NULL)),
  CHECK ((mark_url IS NULL) = (mark_key IS NULL)),
  CHECK ((receipt_logo_url IS NULL) = (receipt_logo_key IS NULL))
);

-- A store's own cover photo on the guest menu; stores without one show the brand colours.
ALTER TABLE stores
  ADD COLUMN cover_url text,
  ADD COLUMN cover_key text,
  ADD CONSTRAINT stores_cover_pair CHECK ((cover_url IS NULL) = (cover_key IS NULL));

-- Carry colours a merchant already set in merchant_settings.extra.theme; malformed values keep the default.
INSERT INTO merchant_brand (merchant_id, primary_color, accent_color)
SELECT ms.merchant_id,
       CASE WHEN lower(ms.extra -> 'theme' ->> 'primary') ~ '^#[0-9a-f]{6}$'
            THEN lower(ms.extra -> 'theme' ->> 'primary') ELSE '#2f5d50' END,
       CASE WHEN lower(ms.extra -> 'theme' ->> 'accent') ~ '^#[0-9a-f]{6}$'
            THEN lower(ms.extra -> 'theme' ->> 'accent') ELSE '#d89245' END
FROM merchant_settings ms
WHERE jsonb_typeof(ms.extra -> 'theme') = 'object'
ON CONFLICT DO NOTHING;

INSERT INTO permissions (code, module, description) VALUES
  ('brand.manage', 'brand', 'Ubah nama brand, logo, warna dan tampilan struk');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'brand.manage' FROM roles r
WHERE r.is_system AND r.name = 'Owner'
ON CONFLICT DO NOTHING;
