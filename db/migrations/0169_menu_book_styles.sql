-- WhatsApp menu book styles and four more sample pictures (ROB-14, issue #1169; owner 8 Nov 2026).
-- 1. The category's "Jenis gambar contoh" gains burger, dessert, mangkuk and snack. Only a wider CHECK: no row changes.
ALTER TABLE categories DROP CONSTRAINT categories_art_kind_check;
ALTER TABLE categories ADD CONSTRAINT categories_art_kind_check
  CHECK (art_kind IN ('umum', 'makanan', 'minuman_panas', 'minuman_dingin', 'pastry', 'paket', 'burger', 'dessert', 'mangkuk', 'snack'));

-- 2. The style of each store's menu book. No row means style "a" (dotted list, no photos), the default. `featured_dish_id`
--    is the dish style "d" shows large; without one, "d" falls back to the plain list.
CREATE TABLE menu_book_settings (
  merchant_id      uuid        NOT NULL REFERENCES merchants(id),
  store_id         uuid        NOT NULL REFERENCES stores(id),
  style            text        NOT NULL DEFAULT 'a' CHECK (style IN ('a', 'b', 'c', 'd')),
  featured_dish_id uuid        REFERENCES dishes(id) ON DELETE SET NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, store_id)
);
