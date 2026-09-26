-- The customer receipt a merchant designs in Servana Studio (ADR-026).
-- One template per merchant and kind; a merchant without a row prints the default template.

CREATE TABLE receipt_templates (
  merchant_id  uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  kind         text NOT NULL DEFAULT 'receipt' CHECK (kind IN ('receipt')),
  -- Ordered blocks, checked by src/lib/printing/template.ts before they are stored.
  blocks       jsonb NOT NULL CHECK (jsonb_typeof(blocks) = 'array' AND jsonb_array_length(blocks) BETWEEN 1 AND 40),
  version      integer NOT NULL DEFAULT 1,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid REFERENCES memberships(id) ON DELETE SET NULL,
  PRIMARY KEY (merchant_id, kind)
);

-- One-colour bitmaps for receipts: photos uploaded in the template editor, and the brand's receipt logo
-- converted on first use (source_url is that logo's address, so a new logo gets a new row).
CREATE TABLE receipt_images (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  source       text NOT NULL CHECK (source IN ('brand', 'upload')),
  source_url   text,
  width        integer NOT NULL CHECK (width BETWEEN 8 AND 384 AND width % 8 = 0),
  height       integer NOT NULL CHECK (height BETWEEN 1 AND 480),
  -- Rows of width / 8 bytes, most significant bit first, 1 = black.
  raster       bytea NOT NULL CHECK (octet_length(raster) = width / 8 * height),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES memberships(id) ON DELETE SET NULL,
  CHECK ((source = 'brand') = (source_url IS NOT NULL))
);

CREATE UNIQUE INDEX receipt_images_brand_url ON receipt_images (merchant_id, source_url) WHERE source = 'brand';
CREATE INDEX receipt_images_merchant ON receipt_images (merchant_id, created_at);
