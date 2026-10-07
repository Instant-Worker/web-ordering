-- Open-price dishes and button colours on Servana Counter (#124).
--
-- An open-price dish has no fixed price: the cashier types one at the till, between the minimum and
-- maximum set in Studio. It is sold only on Counter; Servana Order leaves it out and refuses it. Only
-- a menu dish (kind item) can have an open price, and the range is kept only while it is switched on.
-- `counter_color` is the dish's button colour on Counter, lower-case #rrggbb; null keeps the default.
-- All additive: the previous app version never writes these columns and their defaults pass the checks.
ALTER TABLE dishes
  ADD COLUMN is_open_price  boolean NOT NULL DEFAULT false,
  ADD COLUMN open_price_min bigint,
  ADD COLUMN open_price_max bigint,
  ADD COLUMN counter_color  text;

ALTER TABLE dishes
  ADD CONSTRAINT dishes_open_price_ck CHECK (
    (NOT is_open_price AND open_price_min IS NULL AND open_price_max IS NULL)
    OR (is_open_price AND kind = 'item' AND open_price_min >= 0 AND open_price_max >= open_price_min AND open_price_max <= 100000000)
  ),
  ADD CONSTRAINT dishes_counter_color_ck CHECK (counter_color IS NULL OR counter_color ~ '^#[0-9a-f]{6}$');

-- Typing a price at the till is its own permission: it is not a discount, and an owner may want a
-- cashier to do one without the other. Roles that can already change an order's price with a manual
-- discount get it, so Owner and Manajer toko keep the same powers; others get it in Studio.
INSERT INTO permissions (code, module, description) VALUES
  ('order.open_price', 'order', 'Isi harga menu berharga terbuka di kasir');

INSERT INTO role_permissions (role_id, permission_code)
SELECT role_id, 'order.open_price' FROM role_permissions WHERE permission_code = 'order.discount'
ON CONFLICT DO NOTHING;

-- The range an open-price line was sold within, kept on the order line (null on every other line).
-- Online the price is always inside it. An offline sale already happened at the device's price, so
-- a price outside the range is kept as charged, and this snapshot is what flags it for the manager.
ALTER TABLE order_items
  ADD COLUMN open_price_min bigint,
  ADD COLUMN open_price_max bigint,
  ADD CONSTRAINT order_items_open_price_ck CHECK (
    (open_price_min IS NULL AND open_price_max IS NULL)
    OR (open_price_min >= 0 AND open_price_max >= open_price_min)
  );
