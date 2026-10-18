-- Manager PIN approvals, void events with waste, refunds from Counter and POS follow-ups (#158, ADR-057).
-- Additive: the previous app version ignores every new table and column. Idempotent: running it again
-- changes nothing.

-- 1. A staff member's own approval PIN. `pin_hash` exists since 0001 and was never written; it holds a
--    scrypt hash with its salt. Wrong PINs count up and lock the PIN for a while; a right PIN resets them.
ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS pin_set_at       timestamptz,
  ADD COLUMN IF NOT EXISTS pin_failed_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pin_locked_until timestamptz;
DO $$ BEGIN
  ALTER TABLE memberships ADD CONSTRAINT memberships_pin_failed_count_check CHECK (pin_failed_count >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. One approval: a manager's PIN entered on a Counter device for one stated action on one order,
--    by one cashier. Single use and short lived; `payload` is exactly what was approved (lines and
--    quantities, or the discount), and the command that uses it must match it.
CREATE TABLE IF NOT EXISTS manager_approvals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid NOT NULL REFERENCES merchants(id),
  store_id     uuid NOT NULL,
  device_id    uuid NOT NULL REFERENCES ordering_devices(id),
  action       text NOT NULL CHECK (action IN ('void', 'cancel', 'discount')),
  order_id     uuid NOT NULL REFERENCES orders(id),
  payload      jsonb NOT NULL,
  reason       text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
  requested_by uuid NOT NULL REFERENCES memberships(id),
  approved_by  uuid NOT NULL REFERENCES memberships(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS manager_approvals_order ON manager_approvals (order_id);
CREATE INDEX IF NOT EXISTS manager_approvals_store ON manager_approvals (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS manager_approvals_approver ON manager_approvals (approved_by, created_at DESC);

-- 3. Every PIN entry, right or wrong, for the audit trail and the per-device limit.
CREATE TABLE IF NOT EXISTS manager_pin_attempts (
  id           bigserial PRIMARY KEY,
  merchant_id  uuid NOT NULL REFERENCES merchants(id),
  store_id     uuid NOT NULL,
  device_id    uuid NOT NULL REFERENCES ordering_devices(id),
  manager_id   uuid REFERENCES memberships(id),
  requested_by uuid NOT NULL REFERENCES memberships(id),
  action       text NOT NULL,
  order_id     uuid REFERENCES orders(id),
  outcome      text NOT NULL CHECK (outcome IN ('approved', 'wrong_pin', 'locked', 'no_pin', 'not_allowed', 'rate_limited')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id)
);
CREATE INDEX IF NOT EXISTS manager_pin_attempts_device ON manager_pin_attempts (device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS manager_pin_attempts_manager ON manager_pin_attempts (manager_id, created_at DESC);

-- 4. One void event: a whole line, or part of it ("1 dari 2"). A partial void splits the line, so the
--    voided quantity is its own voided order item (`order_item_id`), cut from `source_item_id`.
--    `wasted` is "sudah dibuat / bahan terbuang": the stock stays out and is recorded as waste.
CREATE TABLE IF NOT EXISTS order_item_voids (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id    uuid NOT NULL REFERENCES merchants(id),
  store_id       uuid NOT NULL,
  order_id       uuid NOT NULL REFERENCES orders(id),
  order_item_id  uuid NOT NULL REFERENCES order_items(id),
  source_item_id uuid REFERENCES order_items(id),
  qty            int NOT NULL CHECK (qty > 0),
  reason         text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
  wasted         boolean NOT NULL DEFAULT false,
  after_kitchen  boolean NOT NULL DEFAULT false,
  approval_id    uuid REFERENCES manager_approvals(id),
  voided_by      uuid REFERENCES memberships(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id),
  UNIQUE (order_item_id)
);
CREATE INDEX IF NOT EXISTS order_item_voids_order ON order_item_voids (order_id);
CREATE INDEX IF NOT EXISTS order_item_voids_store ON order_item_voids (store_id, created_at DESC);

-- 5. Ingredients per void event (QA round 0b on #161). A partial void splits the line, so every void
--    event has its own order item (`order_item_voids.order_item_id` is unique). The 0041 index
--    `ingredient_movements_void_once` (one return per order item and ingredient) therefore stays as it
--    is and still allows a second partial void of one dish. The event id ties the return, and the waste
--    that replaces it, to the void. A waste row may now name the order item it was cooked for.
--    The check is added NOT VALID, as in 0033: no scan of this large table while the previous app
--    version serves, and rows written before this migration are not re-checked; every new write is.
--    (A VALIDATE here would still scan under this migration's lock: the runner wraps each file in one
--    transaction.)
ALTER TABLE ingredient_movements ADD COLUMN IF NOT EXISTS void_id uuid REFERENCES order_item_voids(id);
CREATE UNIQUE INDEX IF NOT EXISTS ingredient_movements_void_event
  ON ingredient_movements (void_id, ingredient_id, type) WHERE void_id IS NOT NULL;
ALTER TABLE ingredient_movements DROP CONSTRAINT IF EXISTS ingredient_movements_check2;
DO $$ BEGIN
  ALTER TABLE ingredient_movements ADD CONSTRAINT ingredient_movements_order_item_check CHECK (
    CASE
      WHEN type IN ('sale', 'sale_void') THEN order_item_id IS NOT NULL AND order_id IS NOT NULL
      WHEN type = 'waste' THEN (order_item_id IS NULL) = (void_id IS NULL) AND (order_item_id IS NULL OR order_id IS NOT NULL)
      ELSE order_item_id IS NULL
    END) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 6. Refunds taken at Counter. A cash refund leaves the drawer of the shift that paid it out
--    (`shift_id`), so that shift's expected cash goes down; QRIS and card refunds stay `pending` for
--    Studio (ADR-034). `approval_id` is the manager's PIN approval behind it.
ALTER TABLE refunds
  ADD COLUMN IF NOT EXISTS shift_id    uuid REFERENCES cashier_shifts(id),
  ADD COLUMN IF NOT EXISTS approval_id uuid REFERENCES manager_approvals(id);
CREATE INDEX IF NOT EXISTS refunds_shift ON refunds (shift_id) WHERE shift_id IS NOT NULL;
ALTER TABLE order_discounts ADD COLUMN IF NOT EXISTS approval_id uuid REFERENCES manager_approvals(id);

-- 7. The manual discount that needs a manager's PIN: one above this percent of the order's subtotal.
--    0 = always ("selalu"), 100 = never ("tidak pernah"); the merchant's default is 20, and a store's
--    own value (null follows the merchant) is coalesced in code (ADR-050). Studio promos never ask.
ALTER TABLE merchant_settings ADD COLUMN IF NOT EXISTS discount_pin_over_percent int NOT NULL DEFAULT 20;
ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS discount_pin_over_percent int;
DO $$ BEGIN
  ALTER TABLE merchant_settings ADD CONSTRAINT merchant_settings_discount_pin_check CHECK (discount_pin_over_percent BETWEEN 0 AND 100);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE store_settings ADD CONSTRAINT store_settings_discount_pin_check CHECK (discount_pin_over_percent BETWEEN 0 AND 100);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 8. "Ubah di POS": a void or cancel after the order went to the POS. No ESB void endpoint is known
--    (assumption, ADR-057), so a manager changes it in the POS and ticks it here.
CREATE TABLE IF NOT EXISTS pos_followups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  store_id    uuid NOT NULL,
  order_id    uuid NOT NULL REFERENCES orders(id),
  kind        text NOT NULL CHECK (kind IN ('void', 'cancel')),
  detail      text NOT NULL CHECK (char_length(detail) BETWEEN 1 AND 500),
  created_by  uuid REFERENCES memberships(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  done_at     timestamptz,
  done_by     uuid REFERENCES memberships(id),          -- null for a platform admin
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id)
);
CREATE INDEX IF NOT EXISTS pos_followups_open ON pos_followups (store_id, created_at) WHERE done_at IS NULL;
