-- Featured dishes, pairing rules and menu schedule guards for Servana Studio (ADR-021).

-- Featured dishes: the merchant's list, or a store's own list (store_id set) that replaces it there.
CREATE TABLE featured_dishes (
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  store_id    uuid REFERENCES stores(id),
  dish_id     uuid NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  sort_order  int NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX featured_dishes_uq ON featured_dishes
  (merchant_id, coalesce(store_id, '00000000-0000-0000-0000-000000000000'), dish_id);

-- "A guest with a dish from this category in the cart is offered dishes from these categories."
CREATE TABLE pairing_rules (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id          uuid NOT NULL REFERENCES merchants(id),
  when_category_id     uuid NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  suggest_category_ids uuid[] NOT NULL CHECK (cardinality(suggest_category_ids) BETWEEN 1 AND 4),
  sort_order           int NOT NULL DEFAULT 0,
  UNIQUE (merchant_id, when_category_id)
);

ALTER TABLE menu_schedules ADD CONSTRAINT menu_schedules_nonempty CHECK (start_time <> end_time);
CREATE INDEX menu_schedules_category ON menu_schedules (category_id) WHERE category_id IS NOT NULL;
CREATE INDEX menu_schedules_dish ON menu_schedules (dish_id) WHERE dish_id IS NOT NULL;
