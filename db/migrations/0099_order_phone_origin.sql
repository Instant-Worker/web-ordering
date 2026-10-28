-- QA M1 on #610 (smoke-610): "Cari" at the till replaced a number the web guest had proved by logging
-- in with a code, so the order's points and its status-page struk went to the number the cashier typed.
-- An order now records where its number came from:
--   guest_typed     typed by the guest at checkout, no proof;
--   guest_proven    the guest's session number, proved by a WhatsApp code (ADR-035);
--   cashier         typed at the till: the cart, "Cari" in Pelanggan, or "Nomor lain" for the struk;
--   counter_proven  proved at the till by a WhatsApp code or the member QR (ADR-077).
-- A proven number is replaced only by another proof. NULL: no number, or an order from before this
-- migration (treated as unproven).
ALTER TABLE orders
  ADD COLUMN customer_phone_origin text
    CONSTRAINT orders_customer_phone_origin_check CHECK (customer_phone_origin IN ('guest_typed', 'guest_proven', 'cashier', 'counter_proven'));

-- Every replacement of an order's number is an event too (QA M1, item 3), with the numbers masked only,
-- as `counter_member_voucher_events` keeps them. `proof`: the guest proved a new number at the till;
-- `receipt`: "Nomor lain" for the struk. Proof rows never count for the earning anomaly.
ALTER TABLE counter_customer_number_events DROP CONSTRAINT counter_customer_number_events_source_check;
ALTER TABLE counter_customer_number_events
  ADD CONSTRAINT counter_customer_number_events_source_check CHECK (source IN ('order_create', 'lookup', 'receipt', 'proof')),
  ADD COLUMN phone_masked text,
  ADD COLUMN previous_phone_masked text;
CREATE INDEX counter_customer_number_events_replaced ON counter_customer_number_events (shift_id) WHERE previous_phone_masked IS NOT NULL;
