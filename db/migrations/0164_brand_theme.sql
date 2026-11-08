-- Theme template per brand (ORD2-10, U14, #1099). Additive: every existing brand reads `kustom`, which is
-- the look it has today, so no guest page changes. The list of valid template keys lives in code
-- (`src/lib/brand/themes.ts`), not in a CHECK, so adding a template needs no migration; an unknown key reads
-- as `kustom`. The three colours and the display font stay in the existing columns.
--
-- theme_key              template the brand started from
-- theme_template_version template version it was applied at ("Perbarui" is offered when the code has a newer one)
-- theme_overrides        structure tokens that differ from the template (cardLayout, density, radius, headerStyle)
-- theme_draft            { key, colors, displayFont, overrides } not yet published; guests never read it
-- theme_previous(_at)    the live state just before a template was applied, kept 30 days for "Kembalikan"

ALTER TABLE merchant_brand
  ADD COLUMN theme_key text NOT NULL DEFAULT 'kustom' CHECK (theme_key ~ '^[a-z0-9_]{1,40}$'),
  ADD COLUMN theme_template_version integer NOT NULL DEFAULT 1 CHECK (theme_template_version >= 1),
  ADD COLUMN theme_overrides jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(theme_overrides) = 'object' AND pg_column_size(theme_overrides) <= 2048),
  ADD COLUMN theme_draft jsonb
    CHECK (theme_draft IS NULL OR (jsonb_typeof(theme_draft) = 'object' AND pg_column_size(theme_draft) <= 2048)),
  ADD COLUMN theme_previous jsonb
    CHECK (theme_previous IS NULL OR (jsonb_typeof(theme_previous) = 'object' AND pg_column_size(theme_previous) <= 2048)),
  ADD COLUMN theme_previous_at timestamptz,
  ADD CONSTRAINT merchant_brand_theme_previous_pair CHECK ((theme_previous IS NULL) = (theme_previous_at IS NULL));

ALTER TABLE brands
  ADD COLUMN theme_key text NOT NULL DEFAULT 'kustom' CHECK (theme_key ~ '^[a-z0-9_]{1,40}$'),
  ADD COLUMN theme_template_version integer NOT NULL DEFAULT 1 CHECK (theme_template_version >= 1),
  ADD COLUMN theme_overrides jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(theme_overrides) = 'object' AND pg_column_size(theme_overrides) <= 2048),
  ADD COLUMN theme_draft jsonb
    CHECK (theme_draft IS NULL OR (jsonb_typeof(theme_draft) = 'object' AND pg_column_size(theme_draft) <= 2048)),
  ADD COLUMN theme_previous jsonb
    CHECK (theme_previous IS NULL OR (jsonb_typeof(theme_previous) = 'object' AND pg_column_size(theme_previous) <= 2048)),
  ADD COLUMN theme_previous_at timestamptz,
  ADD CONSTRAINT brands_theme_previous_pair CHECK ((theme_previous IS NULL) = (theme_previous_at IS NULL));
