-- #608, ADR-077 (PM on #610): every time a cashier puts a guest's number on an order at the till,
-- either typed in the cart ("order.create" with customerPhone) or kept by "Cari" in Pelanggan
-- ("order.customer_phone"), with no proof. The shift anomaly counts, per number and shift, the
-- completed orders the cashier gave a number to, and compares it with the store's staff numbers.
-- No full number is stored here: the scorer reads it from the order, so erasing the guest's number from
-- the order leaves nothing behind. 0099 adds the masked number and the masked number it replaced, for
-- the audit of replacements; those never hold the whole number. A web guest's own number never writes
-- a row.
CREATE TABLE counter_customer_number_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Insert order, for events with the same clock.
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  merchant_id   uuid NOT NULL REFERENCES merchants(id),
  store_id      uuid NOT NULL REFERENCES stores(id),
  order_id      uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  shift_id      uuid REFERENCES cashier_shifts(id),
  source        text NOT NULL CHECK (source IN ('order_create', 'lookup')),
  membership_id uuid REFERENCES memberships(id),
  device_id     uuid NOT NULL REFERENCES ordering_devices(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX counter_customer_number_events_shift ON counter_customer_number_events (shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX counter_customer_number_events_order ON counter_customer_number_events (order_id, created_at DESC, seq DESC);
