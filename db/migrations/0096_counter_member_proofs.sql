-- #403, ADR-077: proof that the guest at the till owns the number, before Counter shows their points
-- or uses one of their vouchers on an order. A WhatsApp code the guest reads out, or the one-time QR
-- from "Poin saya". A proof is for one order and lasts 10 minutes; redeeming checks for a live one.
-- customer_id is the CRM member (no foreign key across the CRM boundary, ADR-018). No number is kept:
-- it is read from the member when needed, so erasing the guest leaves none here.
CREATE TABLE counter_member_proofs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id    uuid NOT NULL REFERENCES merchants(id),
  store_id       uuid NOT NULL REFERENCES stores(id),
  order_id       uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_id    uuid NOT NULL,
  method         text NOT NULL CHECK (method IN ('code', 'member_qr')),
  device_id      uuid NOT NULL REFERENCES ordering_devices(id),
  membership_id  uuid REFERENCES memberships(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  CHECK (expires_at > created_at)
);
CREATE INDEX counter_member_proofs_order ON counter_member_proofs (order_id, expires_at DESC);
