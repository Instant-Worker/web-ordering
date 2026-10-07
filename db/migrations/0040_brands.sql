-- More than one brand in a merchant (ADR-049). merchant_brand stays each merchant's main brand, so no
-- existing row moves; brands holds the others. A store with no brand_id wears the main brand.

CREATE TABLE brands (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id       uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  -- Required: unlike the main brand, an extra brand has no merchant name to fall back to.
  brand_name        text NOT NULL CHECK (char_length(btrim(brand_name)) BETWEEN 1 AND 60),
  tagline           text CHECK (tagline IS NULL OR char_length(tagline) BETWEEN 1 AND 120),
  primary_color     text NOT NULL DEFAULT '#2f5d50' CHECK (primary_color ~ '^#[0-9a-f]{6}$'),
  secondary_color   text NOT NULL DEFAULT '#211c18' CHECK (secondary_color ~ '^#[0-9a-f]{6}$'),
  accent_color      text NOT NULL DEFAULT '#d89245' CHECK (accent_color ~ '^#[0-9a-f]{6}$'),
  display_font      text NOT NULL DEFAULT 'classic' CHECK (display_font IN ('classic', 'modern', 'warm', 'bold')),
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
  -- 1 once created with its name; image changes do not move it.
  version           integer NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((logo_url IS NULL) = (logo_key IS NULL)),
  CHECK ((mark_url IS NULL) = (mark_key IS NULL)),
  CHECK ((receipt_logo_url IS NULL) = (receipt_logo_key IS NULL)),
  -- Target of the stores FK below, so a store can only wear its own merchant's brand.
  UNIQUE (merchant_id, id)
);

-- Guests choose between brands by name, so two brands of one merchant cannot share one.
CREATE UNIQUE INDEX brands_merchant_name ON brands (merchant_id, lower(btrim(brand_name)));

ALTER TABLE stores
  ADD COLUMN brand_id uuid,
  ADD CONSTRAINT stores_brand_fk FOREIGN KEY (merchant_id, brand_id) REFERENCES brands (merchant_id, id);

CREATE INDEX stores_brand ON stores (merchant_id, brand_id) WHERE brand_id IS NOT NULL;
