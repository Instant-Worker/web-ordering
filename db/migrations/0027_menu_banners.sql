-- Promo banners at the top of the guest menu (#100, ADR-039), set up in Servana Studio.
-- Start and end are wall-clock times in each targeted store's own time zone, so a banner that starts
-- at 00:00 starts at local midnight in a WIB store and in a WITA store alike.

-- A banner may link only to its own merchant's dish or category, checked by composite foreign keys.
-- dishes already has UNIQUE (merchant_id, id) from 0001; categories gets the same pair here. Ids are
-- already unique, so the constraint adds an index and changes no row.
ALTER TABLE categories ADD CONSTRAINT categories_merchant_id_id_key UNIQUE (merchant_id, id);

CREATE TABLE menu_banners (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id      uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  image_url        text NOT NULL,
  image_key        text NOT NULL,
  image_width      integer NOT NULL CHECK (image_width > 0),
  image_height     integer NOT NULL CHECK (image_height > 0),
  starts_at        timestamp(0) without time zone NOT NULL,
  -- NULL runs until someone turns the banner off.
  ends_at          timestamp(0) without time zone CHECK (ends_at IS NULL OR ends_at > starts_at),
  -- false: only the stores in menu_banner_stores.
  all_stores       boolean NOT NULL DEFAULT true,
  -- Where a tap leads on the guest menu: one dish, one category, or nowhere (NULL). The kind stays when a
  -- hard delete of the dish or category clears its id, so Studio can say the link target was deleted.
  link_kind        text CHECK (link_kind IN ('dish', 'category')),
  link_dish_id     uuid,
  link_category_id uuid,
  sort_order       integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 999),
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (link_dish_id IS NULL OR link_kind IS NOT DISTINCT FROM 'dish'),
  CHECK (link_category_id IS NULL OR link_kind IS NOT DISTINCT FROM 'category'),
  -- Only the id is cleared on delete; merchant_id stays (PostgreSQL 15+ column list).
  FOREIGN KEY (merchant_id, link_dish_id) REFERENCES dishes (merchant_id, id) ON DELETE SET NULL (link_dish_id),
  FOREIGN KEY (merchant_id, link_category_id) REFERENCES categories (merchant_id, id) ON DELETE SET NULL (link_category_id)
);

CREATE INDEX menu_banners_merchant_idx ON menu_banners (merchant_id, sort_order);

CREATE TABLE menu_banner_stores (
  banner_id   uuid NOT NULL REFERENCES menu_banners(id) ON DELETE CASCADE,
  store_id    uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  PRIMARY KEY (banner_id, store_id)
);

CREATE INDEX menu_banner_stores_store_idx ON menu_banner_stores (store_id);
CREATE INDEX menu_banners_link_dish_idx ON menu_banners (link_dish_id) WHERE link_dish_id IS NOT NULL;
CREATE INDEX menu_banners_link_category_idx ON menu_banners (link_category_id) WHERE link_category_id IS NOT NULL;
