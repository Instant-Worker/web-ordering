-- WhatsApp receipts asked for at Counter (#402, ADR-071 amendment).
-- A Counter order has no page a guest can open (R-ORD-7-02), so each receipt the cashier sends gets
-- a long random token for its own page. One row per order and number: a number corrected at the till
-- gets its own receipt, the same number again sends nothing more. The CRM relay reads these rows and
-- queues the message (dedupe key receipt:{order}:{phone}). Web and QR orders link to their status page
-- and need no row.
-- Additive: the previous app version ignores the table. It touches only tables older than 0084.

CREATE TABLE order_receipts (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid        NOT NULL REFERENCES merchants(id),
  store_id      uuid        NOT NULL REFERENCES stores(id),
  order_id      uuid        NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  token         text        NOT NULL UNIQUE CHECK (token ~ '^[A-Za-z0-9_-]{32,64}$'),
  phone         text        NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  requested_by  uuid        REFERENCES memberships(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, phone)
);

CREATE INDEX order_receipts_merchant_order ON order_receipts (merchant_id, order_id);
