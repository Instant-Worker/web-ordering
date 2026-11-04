-- Order by WhatsApp, part a (ADR-090, #764): the draft an order is built in, and the two values an order
-- placed from a WhatsApp conversation needs. No WhatsApp traffic yet: the draft is made and read by the
-- server only. The wider checks are NOT VALID, as in 0101; 0130 validates them.

-- An order placed from WhatsApp is source 'whatsapp'. Its number came from a message to our number, which
-- proves nothing about who sent it (ADR-091), so it is 'wa_inbound', which is not a proven origin.
ALTER TABLE orders DROP CONSTRAINT orders_source_check;
ALTER TABLE orders ADD CONSTRAINT orders_source_check
  CHECK (source IN ('web','qr_table','kiosk','console','aggregator','pos','whatsapp')) NOT VALID;
ALTER TABLE orders DROP CONSTRAINT orders_customer_phone_origin_check;
ALTER TABLE orders ADD CONSTRAINT orders_customer_phone_origin_check
  CHECK (customer_phone_origin IN ('guest_typed', 'guest_proven', 'cashier', 'counter_proven', 'wa_inbound')) NOT VALID;

-- One open draft per merchant, branch and number. The lines hold what the guest chose (dish, options,
-- quantity, note) and never a price: the price is read from the menu each time the draft is quoted.
-- shown_total and quote_hash are what the guest last read, so "BENAR" confirms exactly that.
CREATE TABLE wa_order_drafts (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id       uuid        NOT NULL,
  store_id          uuid        NOT NULL,
  peer              text        NOT NULL CHECK (peer ~ '^\+[1-9][0-9]{7,14}$'),
  order_channel     text        NOT NULL CHECK (order_channel IN ('takeaway', 'dine_in')),
  customer_name     text        CHECK (customer_name IS NULL OR length(customer_name) BETWEEN 1 AND 40),
  lines             jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(lines) = 'array'),
  status            text        NOT NULL DEFAULT 'collecting'
                    CHECK (status IN ('collecting', 'awaiting_confirm', 'placed', 'replaced', 'cancelled', 'expired')),
  version           integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  shown_total       bigint      CHECK (shown_total >= 0),
  quote_hash        text        CHECK (quote_hash ~ '^[0-9a-f]{64}$'),
  order_id          uuid        REFERENCES orders(id) ON DELETE CASCADE,
  replaces_order_id uuid        REFERENCES orders(id) ON DELETE SET NULL,
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id),
  CHECK ((status = 'placed') = (order_id IS NOT NULL)),
  CHECK (status <> 'awaiting_confirm' OR (shown_total IS NOT NULL AND quote_hash IS NOT NULL))
);
CREATE UNIQUE INDEX wa_order_drafts_open ON wa_order_drafts (merchant_id, store_id, peer) WHERE status IN ('collecting', 'awaiting_confirm');
CREATE INDEX wa_order_drafts_expiry ON wa_order_drafts (expires_at) WHERE status IN ('collecting', 'awaiting_confirm');
