-- #403, ADR-077 (PM conditions on #607): every member voucher used or removed at the till, kept after
-- the discount row is gone. It is the audit of removals, and the shift anomaly counts uses per guest
-- per shift from it, so a voucher used, removed and used again still counts each use.
-- customer_id is the CRM member (no foreign key across the CRM boundary, ADR-018). phone_masked is
-- the masked number only (+62 812-****-7890), so an erased guest leaves no number here.
CREATE TABLE counter_member_voucher_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Insert order, for events with the same clock (a use, removal and use within one second).
  seq              bigint GENERATED ALWAYS AS IDENTITY,
  merchant_id      uuid NOT NULL REFERENCES merchants(id),
  store_id         uuid NOT NULL REFERENCES stores(id),
  order_id         uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  shift_id         uuid REFERENCES cashier_shifts(id),
  action           text NOT NULL CHECK (action IN ('applied', 'removed')),
  customer_id      uuid NOT NULL,
  phone_masked     text NOT NULL,
  discount_id      uuid NOT NULL,
  redemption_id    uuid NOT NULL,
  voucher_name     text NOT NULL,
  amount           bigint NOT NULL CHECK (amount >= 0),
  membership_id    uuid NOT NULL REFERENCES memberships(id),
  device_id        uuid NOT NULL REFERENCES ordering_devices(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX counter_member_voucher_events_shift ON counter_member_voucher_events (shift_id, customer_id) WHERE shift_id IS NOT NULL;
CREATE INDEX counter_member_voucher_events_order ON counter_member_voucher_events (order_id);
