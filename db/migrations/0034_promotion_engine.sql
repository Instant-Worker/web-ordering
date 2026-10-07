-- Promotions guests get automatically in Servana Order (ADR-044, issue #110). Additive: the previous
-- app version never read `promotions`, so widening it is safe while that version still serves.

-- What the promo does. `type` says how `value` reads: a percent, rupiah off, a fixed price, or free units.
ALTER TABLE promotions
  ADD COLUMN kind text NOT NULL DEFAULT 'bill_discount'
    CHECK (kind IN ('bill_discount','dish_discount','special_price','buy_x_get_y','free_item')),
  ADD COLUMN starts_on      date,
  ADD COLUMN ends_on        date,
  -- 1 = Monday ... 7 = Sunday, as store_hours; null means every day.
  ADD COLUMN days_of_week   smallint[]
    CHECK (days_of_week IS NULL OR (cardinality(days_of_week) BETWEEN 1 AND 7 AND days_of_week <@ ARRAY[1,2,3,4,5,6,7]::smallint[])),
  -- Store-local time; the window never runs past midnight.
  ADD COLUMN time_start     time,
  ADD COLUMN time_end       time,
  ADD COLUMN member_only    boolean NOT NULL DEFAULT false,
  ADD COLUMN buy_qty        int CHECK (buy_qty IS NULL OR buy_qty BETWEEN 1 AND 20),
  ADD COLUMN get_qty        int CHECK (get_qty IS NULL OR get_qty BETWEEN 1 AND 20),
  ADD COLUMN reward_dish_id uuid,
  ADD COLUMN created_at     timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at     timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT promotions_reward_dish_fk FOREIGN KEY (merchant_id, reward_dish_id) REFERENCES dishes (merchant_id, id),
  ADD CONSTRAINT promotions_period_check CHECK (starts_on IS NULL OR ends_on IS NULL OR starts_on <= ends_on),
  ADD CONSTRAINT promotions_time_check CHECK ((time_start IS NULL) = (time_end IS NULL) AND (time_start IS NULL OR time_start < time_end)),
  ADD CONSTRAINT promotions_value_check CHECK (value >= 0 AND (max_discount IS NULL OR max_discount > 0) AND min_spend >= 0),
  ADD CONSTRAINT promotions_limits_check CHECK ((usage_limit IS NULL OR usage_limit > 0) AND (per_customer_limit IS NULL OR per_customer_limit > 0));

ALTER TABLE promotions DROP CONSTRAINT promotions_type_check;
ALTER TABLE promotions ADD CONSTRAINT promotions_type_check CHECK (type IN ('percent','amount','free_item','fixed_price'));

-- Rows from before 0034 keep their period and their is_active. The instants become the local dates
-- they fall on in the merchant's first store's timezone (Asia/Jakarta without a store): starts_on is
-- the day starts_at falls on, ends_on the last day before ends_at (an end at midnight is exclusive).
-- Whole days, so a promo that started or ended mid-day now runs that whole day. A free_item row becomes
-- the free_item kind (it has no reward dish yet, so it gives nothing until one is set in Studio); every
-- other row is a bill discount, the only kind the old columns could describe. A row with a voucher
-- code is never applied automatically (ADR-044): Servana Order cannot take codes yet.
UPDATE promotions p
SET starts_on = (p.starts_at AT TIME ZONE tz.name)::date,
    ends_on   = ((p.ends_at - interval '1 microsecond') AT TIME ZONE tz.name)::date,
    kind      = CASE WHEN p.type = 'free_item' THEN 'free_item' ELSE 'bill_discount' END
FROM promotions src
CROSS JOIN LATERAL (
  SELECT coalesce(
    (SELECT s.timezone FROM stores s WHERE s.merchant_id = src.merchant_id ORDER BY s.created_at, s.id LIMIT 1),
    'Asia/Jakarta'
  ) AS name
) tz
WHERE src.id = p.id;

-- The period is store-local dates (starts_on, ends_on); the original instants are no longer written.
ALTER TABLE promotions ALTER COLUMN starts_at DROP NOT NULL, ALTER COLUMN ends_at DROP NOT NULL;
COMMENT ON COLUMN promotions.starts_at IS 'Not written since 0034, which copied it to starts_on (store-local date).';
COMMENT ON COLUMN promotions.ends_at IS 'Not written since 0034, which copied it to ends_on (store-local date).';

CREATE INDEX promotions_merchant ON promotions (merchant_id, is_active);

-- The dishes a dish-level promo covers: each row is one dish or one whole category.
CREATE TABLE promotion_targets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  promotion_id uuid NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
  merchant_id  uuid NOT NULL REFERENCES merchants(id),
  dish_id      uuid,
  category_id  uuid REFERENCES categories(id) ON DELETE CASCADE,
  FOREIGN KEY (merchant_id, dish_id) REFERENCES dishes (merchant_id, id),
  CHECK ((dish_id IS NULL) <> (category_id IS NULL))
);
CREATE UNIQUE INDEX promotion_targets_uq ON promotion_targets (promotion_id, coalesce(dish_id, category_id));

-- Which line a promo discounted (null for a whole-order discount) and the promo as it was applied.
ALTER TABLE order_discounts
  ADD COLUMN order_item_id      uuid REFERENCES order_items(id) ON DELETE CASCADE,
  ADD COLUMN promotion_snapshot jsonb;
CREATE INDEX order_discounts_promotion ON order_discounts (promotion_id) WHERE promotion_id IS NOT NULL;

INSERT INTO permissions (code, module, description) VALUES
  ('promotion.manage', 'promotion', 'Atur promo dan harga khusus');

-- Owner roles already created get it; new Owner roles take every permission at sign-up.
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'promotion.manage' FROM roles r WHERE r.is_system AND r.name = 'Owner'
ON CONFLICT DO NOTHING;
