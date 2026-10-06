-- Dish labels such as "Best Seller" or "Pedas" (#121). Merchant text, shown on dish cards in Servana Order
-- and used as a menu filter. Separate from featured dishes (0011): a label sits on many dishes, a dish
-- carries a few labels.

CREATE TABLE menu_tags (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 24 AND name = btrim(name)),
  -- Optional English name; guests reading in English see the Indonesian name when it is empty.
  name_en     text CHECK (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 24 AND name_en = btrim(name_en))),
  -- A key of the fixed palette in src/lib/menu/tag-palette.ts, so every label stays readable.
  color       text NOT NULL CHECK (color IN ('red', 'orange', 'green', 'blue', 'purple', 'gray')),
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id)
);
CREATE UNIQUE INDEX menu_tags_name_uq ON menu_tags (merchant_id, lower(name));

-- The composite keys keep a label and its dish in the same merchant, whatever the application sends.
-- A dish shows its labels in the merchant's label order (menu_tags.sort_order), so links carry no order.
CREATE TABLE dish_tags (
  merchant_id uuid NOT NULL,
  dish_id     uuid NOT NULL,
  tag_id      uuid NOT NULL,
  PRIMARY KEY (dish_id, tag_id),
  FOREIGN KEY (merchant_id, dish_id) REFERENCES dishes (merchant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (merchant_id, tag_id) REFERENCES menu_tags (merchant_id, id) ON DELETE CASCADE
);
CREATE INDEX dish_tags_tag ON dish_tags (tag_id);
