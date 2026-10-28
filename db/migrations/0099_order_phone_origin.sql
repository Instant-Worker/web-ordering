-- QA M1 on #610 (smoke-610): "Cari" at the till replaced a number the web guest had proved by logging
-- in with a code, so the order's points and its status-page struk went to the number the cashier typed.
-- An order now records where its number came from:
--   guest_typed     typed by the guest at checkout, no proof;
--   guest_proven    the guest's session number, proved by a WhatsApp code (ADR-035);
--   cashier         typed at the till: the cart, "Cari" in Pelanggan, or "Nomor lain" for the struk;
--   counter_proven  proved at the till by a WhatsApp code or the member QR (ADR-077).
-- A proven number is replaced only by another proof. NULL: no number, or an order from before this
-- migration whose number nobody proved (treated as unproven); the backfill below marks the ones a guest
-- proved on Servana Order.
-- 0099 also adds the masked number and the masked number it replaced to the replacement audit (the table
-- of 0098); those never hold the whole number. 0098's own text is left as first applied.
ALTER TABLE orders
  ADD COLUMN customer_phone_origin text
    CONSTRAINT orders_customer_phone_origin_check CHECK (customer_phone_origin IN ('guest_typed', 'guest_proven', 'cashier', 'counter_proven'));

-- BACKFILL:begin
-- Orders placed before this migration: a number the guest proved (identified by a WhatsApp code or the
-- member QR) stays the guest's. Both conditions must hold, so a number a cashier replaced afterwards
-- (the bug this fixes) is not marked proven: CRM kept the order's identified_by, but the identity of the
-- order's current number must be a verified one of the same customer. Orders without a number, and every
-- order made at the till (no proof existed there before this change), stay NULL. Scoped by merchant_id.
UPDATE orders o
   SET customer_phone_origin = 'guest_proven'
  FROM crm_orders co
  JOIN crm_identities i ON i.merchant_id = co.merchant_id AND i.customer_id = co.customer_id AND i.kind = 'phone' AND i.verified_at IS NOT NULL
 WHERE co.merchant_id = o.merchant_id
   AND co.source_order_id = o.id
   AND co.identified_by IN ('phone_otp', 'member_qr')
   AND o.customer_phone IS NOT NULL
   AND o.customer_phone_origin IS NULL
   AND o.source <> 'console'
   AND i.value = o.customer_phone;
-- BACKFILL:end

-- Every replacement of an order's number is an event too (QA M1, item 3), with the numbers masked only,
-- as `counter_member_voucher_events` keeps them. `proof`: the guest proved a new number at the till;
-- `receipt`: "Nomor lain" for the struk. Proof rows never count for the earning anomaly.
ALTER TABLE counter_customer_number_events DROP CONSTRAINT counter_customer_number_events_source_check;
ALTER TABLE counter_customer_number_events
  ADD CONSTRAINT counter_customer_number_events_source_check CHECK (source IN ('order_create', 'lookup', 'receipt', 'proof')),
  ADD COLUMN phone_masked text,
  ADD COLUMN previous_phone_masked text;
CREATE INDEX counter_customer_number_events_replaced ON counter_customer_number_events (shift_id) WHERE previous_phone_masked IS NOT NULL;
