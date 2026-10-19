-- A member voucher used twice (#145, PM decision 18 Oct 2026, ADR-062). When an order's payment settles
-- after its voucher hold was released and the voucher has since gone to another order, the order stays
-- paid at the total the guest paid. Its voucher discount is marked here, "Voucher terpakai ganda", and
-- counts in the cashier shift anomaly score (ADR-053). Only a voucher discount can be marked.
-- Additive only: no existing row changes, and the previous app version ignores the column.

ALTER TABLE order_discounts ADD COLUMN double_used_at timestamptz;
ALTER TABLE order_discounts
  ADD CONSTRAINT order_discounts_double_used_voucher CHECK (double_used_at IS NULL OR crm_voucher_redemption_id IS NOT NULL);
CREATE INDEX order_discounts_double_used ON order_discounts (double_used_at) WHERE double_used_at IS NOT NULL;
