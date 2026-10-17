-- A promo's category target names its merchant, as its dish target already does (0034), so the
-- database refuses a row that pairs one merchant's promo with another merchant's category. Until now
-- only Studio's ownership check refused it (src/server/promotions/admin.ts). Additive: the previous app
-- version writes promotion_targets with the promo's own merchant_id, which the key accepts.

-- A row that pairs merchants never applied (the engine reads targets by merchant and matches a
-- category of the promo's own merchant only), so it is removed rather than kept against the key.
DELETE FROM promotion_targets t
WHERE t.category_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = t.category_id AND c.merchant_id = t.merchant_id);

-- categories has UNIQUE (merchant_id, id) since 0027. Deleting a category still removes its targets.
ALTER TABLE promotion_targets
  ADD CONSTRAINT promotion_targets_category_merchant_fk
  FOREIGN KEY (merchant_id, category_id) REFERENCES categories (merchant_id, id) ON DELETE CASCADE;
