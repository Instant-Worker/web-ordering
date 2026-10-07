-- Scheduled takeaway (ADR-043), review fix: an order has a pickup time exactly when it has a kitchen
-- release time. A pickup time with no release would send the kitchen ticket and POS push at once, for a
-- pickup hours away; 0033_preorder only refused the other half (a release with no pickup time).
-- Kept under this branch's number so it does not take one assigned to another change.
ALTER TABLE orders DROP CONSTRAINT orders_kitchen_release_scheduled;

ALTER TABLE orders
  ADD CONSTRAINT orders_kitchen_release_scheduled CHECK ((scheduled_at IS NULL) = (kitchen_release_at IS NULL));
