-- WhatsApp menu book (ROB-14, issue #1169): the pictures of one store's whole menu that Kak Servi sends at the start of a
-- chat. One row per store, the latest book only: a new book replaces the old pages. `fingerprint` is the hash of what
-- the pages show, so a store whose menu did not change keeps its book. A failed attempt keeps the old pages and says why.
-- Additive: nothing is dropped or rewritten.
CREATE TABLE menu_books (
  merchant_id uuid        NOT NULL REFERENCES merchants(id),
  store_id    uuid        NOT NULL REFERENCES stores(id),
  fingerprint text        NOT NULL DEFAULT '',
  -- [{ "key": object storage key, "url": public address, "kind": "cover" | "menu" | "custom" | "last" }, ...] in page order.
  pages       jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(pages) = 'array'),
  status      text        NOT NULL CHECK (status IN ('ok', 'failed')),
  -- The reason of the last failure, readable by the merchant; null when status is ok.
  error       text        CHECK (error IS NULL OR char_length(error) <= 300),
  rendered_at timestamptz,
  checked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, store_id)
);
