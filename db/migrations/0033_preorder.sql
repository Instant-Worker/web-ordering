-- Pre-orders for takeaway (issue #106, ADR-043). `store_channels.allow_scheduled`, `max_days_ahead`
-- and `orders.scheduled_at` exist since 0001; this adds the slot interval, the minimum lead time and
-- how long before pickup the kitchen gets the order, plus the markers that hold a scheduled order's
-- kitchen ticket and POS push until then. Additive only: the previous app version ignores all of it.

ALTER TABLE store_channels
  ADD COLUMN preorder_slot_min    int NOT NULL DEFAULT 15 CHECK (preorder_slot_min IN (15, 30, 60)),
  ADD COLUMN preorder_lead_min    int NOT NULL DEFAULT 30 CHECK (preorder_lead_min BETWEEN 0 AND 1440),
  ADD COLUMN preorder_kitchen_min int NOT NULL DEFAULT 30 CHECK (preorder_kitchen_min BETWEEN 0 AND 240);

-- NOT VALID: rows written before this migration are not re-checked; every new write is.
ALTER TABLE store_channels
  ADD CONSTRAINT store_channels_max_days_ahead_range CHECK (max_days_ahead BETWEEN 0 AND 14) NOT VALID,
  ADD CONSTRAINT store_channels_scheduled_takeaway CHECK (NOT allow_scheduled OR channel = 'takeaway') NOT VALID;

-- When the kitchen ticket and the POS push of a scheduled order may go (scheduled_at less the
-- store's kitchen minutes), and when the tick released the kitchen ticket.
ALTER TABLE orders
  ADD COLUMN kitchen_release_at  timestamptz,
  ADD COLUMN kitchen_released_at timestamptz,
  ADD CONSTRAINT orders_kitchen_release_scheduled CHECK (kitchen_release_at IS NULL OR scheduled_at IS NOT NULL);

CREATE INDEX orders_kitchen_release_due ON orders (kitchen_release_at)
  WHERE kitchen_release_at IS NOT NULL AND kitchen_released_at IS NULL;

CREATE INDEX orders_store_scheduled ON orders (store_id, scheduled_at)
  WHERE scheduled_at IS NOT NULL;
