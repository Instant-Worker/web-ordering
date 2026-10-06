-- Print toggles for Servana Counter and payment-method order per channel (#122).

---------------------------------------------------------------- 1. What Counter prints
-- A merchant default and a store override, like the other ordering settings: null on the store
-- follows the merchant. Read in code (src/server/stores/config.ts, src/server/counter/store-config.ts),
-- not through effective_store_settings. The defaults keep what Counter did before.
--   print_takeaway_receipt  the receipt Counter prints with the payment that clears a takeaway order
--   print_shift_sales       the sales section (orders, sales, discounts, per method) of the shift report
ALTER TABLE merchant_settings
  ADD COLUMN print_takeaway_receipt boolean NOT NULL DEFAULT true,
  ADD COLUMN print_shift_sales      boolean NOT NULL DEFAULT true;

ALTER TABLE store_settings
  ADD COLUMN print_takeaway_receipt boolean,
  ADD COLUMN print_shift_sales      boolean;

---------------------------------------------------------------- 2. Payment-method order per channel
-- Method codes in the order Servana Order shows them on this channel. Null keeps the default order
-- (the store's own list, else by code). Codes no longer offered are skipped when read; methods not
-- in the list follow the listed ones.
ALTER TABLE store_channels
  ADD COLUMN payment_method_order text[]
    CHECK (payment_method_order IS NULL OR cardinality(payment_method_order) <= 30);
