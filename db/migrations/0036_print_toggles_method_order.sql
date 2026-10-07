-- Print toggles for Servana Counter and payment-method order per channel (#122).

---------------------------------------------------------------- 1. What Counter prints
-- A merchant default and a store override, like the other ordering settings: null on the store
-- follows the merchant. Read in code (src/server/printing/settings.ts, src/server/counter/store-config.ts),
-- not through effective_store_settings, which no longer grows (ADR-050). The defaults keep what
-- Counter did before.
--   print_takeaway_receipt  the receipt Counter prints with the payment that clears a takeaway order
--   print_shift_sales       the sales section (orders, sales, discounts, per method) of the shift report
--   print_table_checker     a Table Checker (lines without prices) with a table order's kitchen tickets
--   print_sold_out          a short notice when staff mark a dish sold out or available again
ALTER TABLE merchant_settings
  ADD COLUMN print_takeaway_receipt boolean NOT NULL DEFAULT true,
  ADD COLUMN print_shift_sales      boolean NOT NULL DEFAULT true,
  ADD COLUMN print_table_checker    boolean NOT NULL DEFAULT false,
  ADD COLUMN print_sold_out         boolean NOT NULL DEFAULT false;

ALTER TABLE store_settings
  ADD COLUMN print_takeaway_receipt boolean,
  ADD COLUMN print_shift_sales      boolean,
  ADD COLUMN print_table_checker    boolean,
  ADD COLUMN print_sold_out         boolean;

-- The two new papers. The list only grows, so the previous app version's jobs still fit.
ALTER TABLE print_jobs DROP CONSTRAINT print_jobs_type_check;
ALTER TABLE print_jobs ADD CONSTRAINT print_jobs_type_check
  CHECK (type IN ('receipt', 'kitchen_ticket', 'bill', 'table_qr', 'shift_report', 'void_ticket', 'table_checker', 'availability_notice'));

---------------------------------------------------------------- 2. Payment-method order per channel
-- Method codes in the order Servana Order shows them on this channel. Null keeps the default order
-- (the store's own list, else by code). Codes no longer offered are skipped when read; methods not
-- in the list follow the listed ones. The check backs what Studio saves: 1 to 30 codes, none null,
-- empty or longer than 64 characters (array_to_string skips nulls, so they are refused separately).
ALTER TABLE store_channels
  ADD COLUMN payment_method_order text[]
    CHECK (payment_method_order IS NULL OR (
      cardinality(payment_method_order) BETWEEN 1 AND 30
      AND array_position(payment_method_order, NULL) IS NULL
      AND array_to_string(payment_method_order, ',') ~ '^[^,]{1,64}(,[^,]{1,64})*$'));
