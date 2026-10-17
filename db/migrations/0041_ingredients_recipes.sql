-- Ingredients, recipes and ingredient stock per store, for food cost (ADR-051, issue #150).
-- Quantities are bigint thousandths of the ingredient's unit (18 g = 18000), money is integer rupiah.
-- Finished-dish stock (store_stock, stock_movements) is unchanged.

CREATE TABLE ingredients (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL REFERENCES merchants(id),
  name            text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  unit            text NOT NULL CHECK (unit IN ('g', 'ml', 'pcs')),
  -- The merchant's purchase price as staff buy it: pack_cost rupiah for pack_qty_milli of the unit
  -- (Rp250.000 per 1.000 g). A store's own last purchase price, when it has one, comes first.
  pack_qty_milli  bigint NOT NULL CHECK (pack_qty_milli BETWEEN 1 AND 1000000000),
  pack_cost       bigint NOT NULL CHECK (pack_cost BETWEEN 0 AND 1000000000),
  price_updated_at timestamptz NOT NULL DEFAULT now(),
  low_stock_milli bigint CHECK (low_stock_milli IS NULL OR low_stock_milli >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  UNIQUE (merchant_id, id)
);
CREATE UNIQUE INDEX ingredients_name_uq ON ingredients (merchant_id, lower(btrim(name))) WHERE deleted_at IS NULL;

-- A dish's recipe. A customization option's ingredients are the recipe of its child (modifier) dish.
CREATE TABLE recipe_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid NOT NULL,
  dish_id       uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  qty_milli     bigint NOT NULL CHECK (qty_milli BETWEEN 1 AND 1000000000),
  sort_order    int NOT NULL DEFAULT 0,
  UNIQUE (dish_id, ingredient_id),
  FOREIGN KEY (merchant_id, dish_id) REFERENCES dishes (merchant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (merchant_id, ingredient_id) REFERENCES ingredients (merchant_id, id)
);
CREATE INDEX recipe_lines_ingredient ON recipe_lines (ingredient_id);

-- A balance pairs a store and an ingredient of the same merchant, as every other costing table does.
CREATE TABLE ingredient_stock (
  merchant_id       uuid NOT NULL,
  store_id          uuid NOT NULL,
  ingredient_id     uuid NOT NULL,
  qty_on_hand_milli bigint NOT NULL DEFAULT 0,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, ingredient_id),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id),
  FOREIGN KEY (merchant_id, ingredient_id) REFERENCES ingredients (merchant_id, id)
);

-- A store's last purchase price, from its latest delivery recorded with what it cost. Costs at the
-- store use it before the merchant's price.
CREATE TABLE ingredient_store_prices (
  merchant_id    uuid NOT NULL,
  store_id       uuid NOT NULL,
  ingredient_id  uuid NOT NULL,
  pack_qty_milli bigint NOT NULL CHECK (pack_qty_milli BETWEEN 1 AND 1000000000),
  pack_cost      bigint NOT NULL CHECK (pack_cost BETWEEN 0 AND 1000000000),
  priced_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, ingredient_id),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id),
  FOREIGN KEY (merchant_id, ingredient_id) REFERENCES ingredients (merchant_id, id)
);

-- The ledger. value is the movement's worth in rupiah, signed like the quantity: a sale of 18 g of
-- coffee at Rp250 per g is qty_milli -18000, value -4500. Food cost of an order item = -sum(value) of
-- its sale and sale_void rows, at the cost when it went to the kitchen.
CREATE TABLE ingredient_movements (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid NOT NULL,
  store_id      uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  type          text NOT NULL CHECK (type IN ('stock_in', 'stock_out', 'waste', 'opname', 'sale', 'sale_void')),
  qty_milli     bigint NOT NULL CHECK (qty_milli <> 0),
  value         bigint NOT NULL,
  order_id      uuid REFERENCES orders(id),
  order_item_id uuid REFERENCES order_items(id),
  reason        text CHECK (reason IS NULL OR char_length(reason) <= 300),
  created_by    uuid REFERENCES memberships(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id),
  FOREIGN KEY (merchant_id, ingredient_id) REFERENCES ingredients (merchant_id, id),
  CHECK (type NOT IN ('stock_in', 'sale_void') OR qty_milli > 0),
  CHECK (type NOT IN ('stock_out', 'waste', 'sale') OR qty_milli < 0),
  CHECK ((type IN ('sale', 'sale_void')) = (order_item_id IS NOT NULL AND order_id IS NOT NULL))
);
CREATE INDEX ingredient_movements_store ON ingredient_movements (store_id, ingredient_id, created_at DESC);
CREATE INDEX ingredient_movements_order ON ingredient_movements (order_id) WHERE order_id IS NOT NULL;
-- An order item takes each ingredient once and gives it back once.
CREATE UNIQUE INDEX ingredient_movements_sale_once ON ingredient_movements (order_item_id, ingredient_id) WHERE type = 'sale';
CREATE UNIQUE INDEX ingredient_movements_void_once ON ingredient_movements (order_item_id, ingredient_id) WHERE type = 'sale_void';

-- Every movement updates the store's balance, as apply_stock_movement does for dishes.
CREATE FUNCTION apply_ingredient_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO ingredient_stock AS s (merchant_id, store_id, ingredient_id, qty_on_hand_milli)
  VALUES (NEW.merchant_id, NEW.store_id, NEW.ingredient_id, NEW.qty_milli)
  ON CONFLICT (store_id, ingredient_id) DO UPDATE SET qty_on_hand_milli = s.qty_on_hand_milli + NEW.qty_milli, updated_at = now();
  RETURN NEW;
END $$;
CREATE TRIGGER ingredient_movements_apply AFTER INSERT ON ingredient_movements
  FOR EACH ROW EXECUTE FUNCTION apply_ingredient_movement();
