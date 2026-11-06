-- Nomor buzzer (ORD2-13a, ADR-098): the number on the pager a guest takes at the counter, typed at checkout.
-- Read in code with the other newer settings, not through effective_store_settings (ADR-050).

---------------------------------------------------------------- 1. Settings
-- buzzer_mode: off asks nothing, optional lets the guest skip it, required refuses an order without it.
-- buzzer_max is the top of the range shown to guests (1..buzzer_max); the hard limit is 4 digits.
-- A merchant default and a store override, like the other ordering settings: null on the store follows the merchant.
ALTER TABLE merchant_settings
  ADD COLUMN buzzer_mode text    NOT NULL DEFAULT 'off' CHECK (buzzer_mode IN ('off', 'optional', 'required')),
  ADD COLUMN buzzer_max  integer NOT NULL DEFAULT 99    CHECK (buzzer_max BETWEEN 1 AND 9999);

ALTER TABLE store_settings
  ADD COLUMN buzzer_mode text    CHECK (buzzer_mode IN ('off', 'optional', 'required')),
  ADD COLUMN buzzer_max  integer CHECK (buzzer_max BETWEEN 1 AND 9999);

---------------------------------------------------------------- 2. The number on an order
-- Not customer data: it is never sent to ESB as a customer field (R-BZ-07).
ALTER TABLE orders
  ADD COLUMN buzzer_number smallint CHECK (buzzer_number BETWEEN 1 AND 9999);

-- One number, one open order per store. Open = not yet completed, cancelled, expired or refunded; the number is
-- free again the moment the order leaves this list. A test order (Studio's "Coba") never holds a number.
-- The server checks first for a friendly message; this index decides a race between two checkouts.
CREATE UNIQUE INDEX orders_open_buzzer_uq ON orders (store_id, buzzer_number)
  WHERE buzzer_number IS NOT NULL
    AND NOT is_test
    AND status IN ('pending_payment', 'placed', 'sent_to_pos', 'pos_failed', 'preparing', 'ready');
