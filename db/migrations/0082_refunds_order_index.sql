-- The guest's status page sums an order's pending refunds by `refunds.order_id` and `status` on every
-- poll, and keeps polling while a refund is pending (#480, review of #396). 0001 left the column unindexed.
CREATE INDEX IF NOT EXISTS refunds_order ON refunds (order_id, status);
