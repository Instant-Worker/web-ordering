-- A discount approval for an order the cashier is still ringing up at Counter (#281, ADR-070).
-- The approval names the order id the app made for the new order (`new_order_id`) before that order
-- exists, so `order_id` is empty until `createOrder` spends the approval in the transaction that writes
-- the order; it then sets `order_id` to the same id. Only a discount can be asked for that way.
-- Additive: the previous app version always writes `order_id` and never reads `new_order_id`.
-- Idempotent: running it again changes nothing.

ALTER TABLE manager_approvals ADD COLUMN IF NOT EXISTS new_order_id uuid;
ALTER TABLE manager_approvals ALTER COLUMN order_id DROP NOT NULL;

-- NOT VALID, as in 0047: no scan of the existing rows under the lock while the previous version serves.
-- Every existing row has order_id set, so it holds for them anyway; every new write is checked.
DO $$ BEGIN
  ALTER TABLE manager_approvals ADD CONSTRAINT manager_approvals_new_order_check CHECK (
    (order_id IS NOT NULL OR (action = 'discount' AND new_order_id IS NOT NULL))
    AND (new_order_id IS NULL OR order_id IS NULL OR order_id = new_order_id)
  ) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
