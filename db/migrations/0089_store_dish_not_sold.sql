-- "Tidak dijual di cabang ini" (#421, PM 20 Okt 2026): a menu item a branch does not sell at all.
-- Guests and the cashier at that branch do not see it, the POS menu leaves it out, and it is not
-- "Habis": that stays `store_dish_prices.is_available = false`, a dish the branch sells but ran out of.
-- One row per branch and item, for every channel, so a channel the branch turns on later does not
-- show it either. A branch with no rows sells the whole menu, so a branch added later shows everything.
-- Quick add writes a row for each other branch; the item editor's "Jual di cabang ini" deletes it.
-- Existing rows of store_dish_prices are untouched.
CREATE TABLE store_dish_not_sold (
  store_id   uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  dish_id    uuid NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, dish_id)
);

-- "Where is this item not sold?" for the item editor and the quick add screen.
CREATE INDEX store_dish_not_sold_dish_idx ON store_dish_not_sold (dish_id);
