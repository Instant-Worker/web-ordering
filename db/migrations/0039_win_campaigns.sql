-- Self-order prize campaigns (ADR-048): Direct Win and Scratch & Win. After a paid self order that
-- meets the condition, the server draws once per order; a win gives a CRM voucher or bonus points
-- through the existing voucher and points ledgers. CRM tables only, no foreign keys to ordering
-- tables (ADR-019). Additive: the previous app version never reads these tables, and the one column
-- added to crm_vouchers is nullable, so its inserts keep working.

CREATE TABLE crm_win_campaigns (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL,
  name               text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  kind               text NOT NULL CHECK (kind IN ('direct','scratch')),
  starts_at          timestamptz NOT NULL,
  ends_at            timestamptz NOT NULL,
  store_ids          uuid[],                                   -- NULL = every store
  condition_type     text NOT NULL CHECK (condition_type IN ('min_spend','dish')),
  min_spend          bigint NOT NULL DEFAULT 0 CHECK (min_spend >= 0),   -- rupiah, against the order subtotal
  condition_dish_id  uuid,
  prize_type         text NOT NULL CHECK (prize_type IN ('voucher','points')),
  voucher_program_id uuid,
  prize_points       int CHECK (prize_points BETWEEN 1 AND 1000000),
  quota_total        int NOT NULL CHECK (quota_total > 0),     -- prizes that can be won in total
  prizes_won         int NOT NULL DEFAULT 0 CHECK (prizes_won >= 0 AND prizes_won <= quota_total),
  win_chance_bp      int NOT NULL CHECK (win_chance_bp BETWEEN 1 AND 10000),  -- basis points: 2500 = 25%
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id),
  FOREIGN KEY (merchant_id, voucher_program_id) REFERENCES crm_voucher_programs(merchant_id, id),
  CHECK (starts_at < ends_at),
  CHECK ((condition_type = 'dish') = (condition_dish_id IS NOT NULL)),
  CHECK ((prize_type = 'voucher') = (voucher_program_id IS NOT NULL)),
  CHECK ((prize_type = 'points') = (prize_points IS NOT NULL))
);
CREATE INDEX crm_win_campaigns_live ON crm_win_campaigns (merchant_id, ends_at) WHERE is_active;

-- One draw per order, whatever campaign it played: the unique index is what makes a draw happen once.
-- A win for a guest who gave no phone or email waits as 'unclaimed' until they give one.
CREATE TABLE crm_win_draws (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id          uuid NOT NULL,
  campaign_id          uuid NOT NULL,
  source_order_id      uuid NOT NULL,
  store_id             uuid NOT NULL,
  outcome              text NOT NULL CHECK (outcome IN ('won','lost')),
  prize_status         text CHECK (prize_status IN ('awarded','unclaimed')),
  customer_id          uuid,
  voucher_id           uuid,
  point_transaction_id uuid,
  drawn_at             timestamptz NOT NULL DEFAULT now(),
  awarded_at           timestamptz,
  UNIQUE (source_order_id),
  FOREIGN KEY (merchant_id, campaign_id) REFERENCES crm_win_campaigns(merchant_id, id),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id),
  FOREIGN KEY (merchant_id, voucher_id) REFERENCES crm_vouchers(merchant_id, id),
  FOREIGN KEY (point_transaction_id) REFERENCES crm_point_transactions(id),
  CHECK ((outcome = 'won') = (prize_status IS NOT NULL)),
  CHECK ((prize_status = 'awarded') = (awarded_at IS NOT NULL AND customer_id IS NOT NULL)),
  CHECK (prize_status IS DISTINCT FROM 'awarded' OR voucher_id IS NOT NULL OR point_transaction_id IS NOT NULL)
);
CREATE INDEX crm_win_draws_campaign ON crm_win_draws (campaign_id, outcome);

-- The order a prize voucher was won with. Points are kept to one per order by their ledger's
-- idempotency key; this unique index does the same for a voucher prize, under the lock and the draw's
-- own unique order id.
ALTER TABLE crm_vouchers ADD COLUMN source_order_id uuid;
CREATE UNIQUE INDEX crm_vouchers_win_order_uq ON crm_vouchers (merchant_id, source_order_id)
  WHERE reason = 'campaign' AND source_order_id IS NOT NULL;
