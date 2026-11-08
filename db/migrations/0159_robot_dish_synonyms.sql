-- Synonyms the merchant gives a dish ("nasgor" for Nasi Goreng), ROB-11 (#1108). Kak Servi swaps a synonym for the dish name in the guest's text
-- before the reader runs, on the server and from the menu in the database. A synonym belongs to one dish of the merchant: the same word for two dishes
-- would be a guess, so it is refused. `synonym_norm` is the word as `wordsOf` reads it (lower case, no accents, single spaces).
CREATE TABLE dish_synonyms (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid        NOT NULL,
  dish_id       uuid        NOT NULL,
  synonym       text        NOT NULL CHECK (char_length(synonym) BETWEEN 2 AND 40),
  synonym_norm  text        NOT NULL CHECK (char_length(synonym_norm) BETWEEN 2 AND 40),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, synonym_norm),
  -- The dish must belong to the same merchant as the synonym (as dish_tags, 0035).
  FOREIGN KEY (merchant_id, dish_id) REFERENCES dishes (merchant_id, id) ON DELETE CASCADE
);
CREATE INDEX dish_synonyms_dish_idx ON dish_synonyms (dish_id);
