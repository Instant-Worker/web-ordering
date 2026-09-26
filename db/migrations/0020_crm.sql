-- CRM loyalty module (ADR-018): customer profiles, order log, points and tiers, vouchers, segments,
-- campaigns and recommendation data.
--
-- Every table is prefixed crm_ and none of them references an ordering, menu or account table.
-- Merchant, store, order and dish ids are kept as plain uuid values, so the module talks to the rest
-- of the platform only through event_outbox and the functions in src/server/crm/api.ts, and can move
-- to its own database later without untangling foreign keys.

---------------------------------------------------------------- Loyalty programme and tiers
CREATE TABLE crm_programs (
  merchant_id              uuid PRIMARY KEY,
  is_active                boolean NOT NULL DEFAULT true,
  spend_per_point          bigint  NOT NULL DEFAULT 10000 CHECK (spend_per_point > 0),  -- rupiah for 1 point
  point_value              bigint  NOT NULL DEFAULT 100 CHECK (point_value >= 0),       -- rupiah 1 point is worth
  points_expiry_months     int     NOT NULL DEFAULT 12 CHECK (points_expiry_months BETWEEN 1 AND 60),
  min_redeem_points        int     NOT NULL DEFAULT 100 CHECK (min_redeem_points > 0),
  max_redeem_percent       int     NOT NULL DEFAULT 50 CHECK (max_redeem_percent BETWEEN 1 AND 100),
  redeem_requires_verified boolean NOT NULL DEFAULT true,
  tier_window_months       int     NOT NULL DEFAULT 12 CHECK (tier_window_months BETWEEN 1 AND 36),
  nightly_run_at           timestamptz,                                                  -- last tier and score recompute
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE crm_tiers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL,
  name            text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  rank            int  NOT NULL CHECK (rank >= 0),
  min_spend       bigint NOT NULL CHECK (min_spend >= 0),             -- spend inside the tier window
  earn_multiplier numeric(4,2) NOT NULL DEFAULT 1 CHECK (earn_multiplier BETWEEN 1 AND 10),
  benefits        text,
  color           text NOT NULL DEFAULT '#8a8f98' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id),
  UNIQUE (merchant_id, rank),
  CHECK (rank > 0 OR min_spend = 0)                                   -- the entry tier needs no spend
);
CREATE UNIQUE INDEX crm_tiers_name_uq ON crm_tiers (merchant_id, lower(name));

---------------------------------------------------------------- Customers
CREATE TABLE crm_customers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id    uuid NOT NULL,
  full_name      text,
  birth_date     date,
  tier_id        uuid,
  points_balance bigint NOT NULL DEFAULT 0 CHECK (points_balance >= 0),  -- sum of open point lots
  order_count    int    NOT NULL DEFAULT 0 CHECK (order_count >= 0),     -- completed orders
  total_spent    bigint NOT NULL DEFAULT 0 CHECK (total_spent >= 0),     -- completed, net of refunds
  first_order_at timestamptz,
  last_order_at  timestamptz,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','merged','erased')),
  merged_into_id uuid REFERENCES crm_customers(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id),
  FOREIGN KEY (merchant_id, tier_id) REFERENCES crm_tiers(merchant_id, id),
  CHECK ((status = 'merged') = (merged_into_id IS NOT NULL))
);
CREATE INDEX crm_customers_last_order ON crm_customers (merchant_id, last_order_at DESC) WHERE status = 'active';

-- A phone number or email that identifies a customer. One value belongs to one customer per merchant.
-- Phones are E.164 (+6281234567890); emails are lowercased.
CREATE TABLE crm_identities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('phone','email')),
  value       text NOT NULL,
  verified_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id),
  UNIQUE (merchant_id, kind, value),
  CHECK (kind <> 'phone' OR value ~ '^\+[1-9][0-9]{7,14}$'),
  CHECK (kind <> 'email' OR (value = lower(value) AND value ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'))
);
CREATE INDEX crm_identities_customer ON crm_identities (customer_id);

-- Consent history (UU PDP): every change is a new row, so it can be shown when and where a customer
-- agreed or withdrew. The current state is the latest row per customer, channel and purpose.
CREATE TABLE crm_consents (
  id          bigserial PRIMARY KEY,
  merchant_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  channel     text NOT NULL CHECK (channel IN ('whatsapp','email')),
  purpose     text NOT NULL CHECK (purpose IN ('marketing')),
  granted     boolean NOT NULL,
  source      text NOT NULL CHECK (source IN ('checkout','kiosk','counter','studio','unsubscribe','import')),
  recorded_by uuid,                                   -- membership, when staff recorded it
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id)
);
CREATE INDEX crm_consents_latest ON crm_consents (customer_id, channel, purpose, recorded_at DESC, id DESC);

CREATE VIEW crm_current_consents AS
SELECT DISTINCT ON (customer_id, channel, purpose)
       merchant_id, customer_id, channel, purpose, granted, source, recorded_at
  FROM crm_consents
 ORDER BY customer_id, channel, purpose, recorded_at DESC, id DESC;

CREATE TABLE crm_tier_changes (
  id           bigserial PRIMARY KEY,
  merchant_id  uuid NOT NULL,
  customer_id  uuid NOT NULL,
  from_tier_id uuid,
  to_tier_id   uuid,
  reason       text NOT NULL CHECK (reason IN ('spend','expiry','manual','programme')),
  changed_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id)
);
CREATE INDEX crm_tier_changes_customer ON crm_tier_changes (customer_id, changed_at DESC);

-- Short-lived QR a customer shows at a kiosk or counter. Only the hash is stored; single use.
CREATE TABLE crm_member_tokens (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id    uuid NOT NULL,
  customer_id    uuid NOT NULL,
  token_hash     text NOT NULL UNIQUE,
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz,
  used_device_id uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id)
);

---------------------------------------------------------------- Order log
-- A copy of each order the ordering side reported, kept in sync with its latest state.
CREATE TABLE crm_orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL,
  customer_id     uuid,
  source_order_id uuid NOT NULL,
  store_id        uuid NOT NULL,
  order_no        text NOT NULL,
  source          text NOT NULL CHECK (source IN ('web','qr_table','kiosk','console','aggregator','pos')),
  channel         text NOT NULL,
  device_id       uuid,
  identified_by   text NOT NULL DEFAULT 'none'
                    CHECK (identified_by IN ('member_qr','phone_otp','phone_typed','email_typed','receipt_phone','staff','none')),
  status          text NOT NULL,
  payment_status  text NOT NULL,
  subtotal        bigint NOT NULL DEFAULT 0,
  discount_total  bigint NOT NULL DEFAULT 0,
  grand_total     bigint NOT NULL DEFAULT 0,
  refunded_amount bigint NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
  counted_spend   bigint NOT NULL DEFAULT 0,   -- what this order currently adds to crm_customers.total_spent
  points_earned   int    NOT NULL DEFAULT 0 CHECK (points_earned >= 0),  -- net points this order gave
  earn_multiplier numeric(4,2),                -- tier multiplier fixed when the order first earned
  ordered_at      timestamptz NOT NULL,
  completed_at    timestamptz,
  synced_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, source_order_id),
  UNIQUE (merchant_id, id),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id)
);
CREATE INDEX crm_orders_customer ON crm_orders (customer_id, ordered_at DESC);
CREATE INDEX crm_orders_merchant_time ON crm_orders (merchant_id, ordered_at DESC);

CREATE TABLE crm_order_items (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crm_order_id            uuid NOT NULL REFERENCES crm_orders(id) ON DELETE CASCADE,
  parent_id               uuid REFERENCES crm_order_items(id) ON DELETE CASCADE,
  source_item_id          uuid NOT NULL,
  dish_id                 uuid NOT NULL,
  customization_option_id uuid,
  depth                   int  NOT NULL DEFAULT 0 CHECK (depth >= 0),
  name                    text NOT NULL,
  qty                     int  NOT NULL CHECK (qty > 0),
  unit_price              bigint NOT NULL,
  line_total              bigint NOT NULL,
  UNIQUE (crm_order_id, source_item_id),
  CHECK ((parent_id IS NULL) = (depth = 0))
);
CREATE INDEX crm_order_items_dish ON crm_order_items (dish_id) WHERE depth = 0;

-- Every event CRM has applied, so a replayed outbox row changes nothing twice.
CREATE TABLE crm_inbound_events (
  source       text NOT NULL,              -- 'outbox', 'api'
  event_id     text NOT NULL,
  merchant_id  uuid NOT NULL,
  event_type   text NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, event_id)
);

---------------------------------------------------------------- Points ledger
-- Balances never change in place. Each change is a transaction; points earned are lots that expire
-- on their own date, and redemptions and expiries draw lots oldest first (crm_point_lot_usages).
CREATE TABLE crm_point_transactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL,
  customer_id     uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('earn','bonus','restore','redeem','expire','adjust','reverse')),
  points          int  NOT NULL CHECK (points <> 0),
  status          text NOT NULL DEFAULT 'posted' CHECK (status IN ('held','posted','released')),
  crm_order_id    uuid,
  reference       text,                    -- ordering order id of a hold, voucher id of a reward
  idempotency_key text NOT NULL,
  note            text,
  created_by      uuid,                    -- membership for staff adjustments
  hold_expires_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  posted_at       timestamptz,
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id),
  FOREIGN KEY (merchant_id, crm_order_id) REFERENCES crm_orders(merchant_id, id),
  UNIQUE (merchant_id, idempotency_key),
  CHECK (kind NOT IN ('earn','bonus','restore') OR points > 0),   -- restore: points back from a cancelled order
  CHECK (kind NOT IN ('redeem','expire','reverse') OR points < 0),
  CHECK ((status = 'held') = (hold_expires_at IS NOT NULL) OR status = 'released'),
  CHECK (status <> 'held' OR kind = 'redeem'),
  CHECK (kind <> 'adjust' OR (created_by IS NOT NULL AND note IS NOT NULL))
);
CREATE INDEX crm_point_transactions_customer ON crm_point_transactions (customer_id, created_at DESC);
CREATE INDEX crm_point_transactions_holds ON crm_point_transactions (hold_expires_at) WHERE status = 'held';

CREATE TABLE crm_point_lots (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id         uuid NOT NULL,
  customer_id         uuid NOT NULL,
  earn_transaction_id uuid NOT NULL UNIQUE REFERENCES crm_point_transactions(id),
  points_earned       int  NOT NULL CHECK (points_earned > 0),
  points_remaining    int  NOT NULL CHECK (points_remaining BETWEEN 0 AND points_earned),
  expires_at          timestamptz NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id)
);
CREATE INDEX crm_point_lots_open ON crm_point_lots (customer_id, expires_at) WHERE points_remaining > 0;
CREATE INDEX crm_point_lots_expiry ON crm_point_lots (expires_at) WHERE points_remaining > 0;

CREATE TABLE crm_point_lot_usages (
  lot_id         uuid NOT NULL REFERENCES crm_point_lots(id),
  transaction_id uuid NOT NULL REFERENCES crm_point_transactions(id),
  points         int  NOT NULL CHECK (points > 0),
  PRIMARY KEY (lot_id, transaction_id)
);
CREATE INDEX crm_point_lot_usages_tx ON crm_point_lot_usages (transaction_id);

---------------------------------------------------------------- Vouchers
-- A voucher programme is the rule; vouchers are codes issued to one customer (welcome, birthday,
-- reward for points, campaign). A programme with a shared code can be used without issuing.
-- These are CRM vouchers; store-wide promo codes stay in the ordering `promotions` table.
CREATE TABLE crm_voucher_programs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL,
  name               text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  discount_type      text NOT NULL CHECK (discount_type IN ('percent','amount','free_dish')),
  value              bigint NOT NULL CHECK (value >= 0),         -- percent (1-100) or rupiah
  max_discount       bigint CHECK (max_discount > 0),
  min_spend          bigint NOT NULL DEFAULT 0 CHECK (min_spend >= 0),
  free_dish_id       uuid,
  store_ids          uuid[],                                     -- NULL = every store
  channels           text[],                                     -- NULL = every channel
  shared_code        text CHECK (shared_code ~ '^[A-Z0-9]{3,20}$'),
  valid_days         int NOT NULL DEFAULT 30 CHECK (valid_days BETWEEN 1 AND 365),
  starts_at          timestamptz,
  ends_at            timestamptz,
  usage_limit        int CHECK (usage_limit > 0),                -- total redemptions
  per_customer_limit int NOT NULL DEFAULT 1 CHECK (per_customer_limit > 0),
  points_cost        int CHECK (points_cost > 0),                -- reward catalogue price, NULL = not a reward
  min_tier_rank      int NOT NULL DEFAULT 0,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id),
  CHECK (discount_type <> 'percent' OR value BETWEEN 1 AND 100),
  CHECK (discount_type <> 'amount' OR value > 0),
  CHECK ((discount_type = 'free_dish') = (free_dish_id IS NOT NULL)),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at)
);
CREATE UNIQUE INDEX crm_voucher_programs_code_uq ON crm_voucher_programs (merchant_id, shared_code)
  WHERE shared_code IS NOT NULL;

CREATE TABLE crm_vouchers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL,
  program_id  uuid NOT NULL,
  customer_id uuid NOT NULL,
  code        text NOT NULL CHECK (code ~ '^[A-Z0-9-]{6,24}$'),
  reason      text NOT NULL CHECK (reason IN ('welcome','birthday','winback','reward','campaign','automation','manual','apology')),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','used','expired','void')),
  issued_at   timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  issued_by   uuid,
  UNIQUE (merchant_id, code),
  UNIQUE (merchant_id, id),
  FOREIGN KEY (merchant_id, program_id) REFERENCES crm_voucher_programs(merchant_id, id),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id),
  CHECK ((status = 'used') = (used_at IS NOT NULL))
);
CREATE INDEX crm_vouchers_customer ON crm_vouchers (customer_id, status, expires_at);

-- One use of a voucher or shared code on an order. Held at checkout, committed once paid.
CREATE TABLE crm_voucher_redemptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL,
  program_id      uuid NOT NULL,
  voucher_id      uuid,
  customer_id     uuid,
  source_order_id uuid NOT NULL,
  discount_amount bigint NOT NULL CHECK (discount_amount >= 0),
  status          text NOT NULL DEFAULT 'held' CHECK (status IN ('held','committed','released')),
  hold_expires_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  committed_at    timestamptz,
  FOREIGN KEY (merchant_id, program_id) REFERENCES crm_voucher_programs(merchant_id, id),
  FOREIGN KEY (merchant_id, voucher_id) REFERENCES crm_vouchers(merchant_id, id),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id),
  CHECK ((status = 'committed') = (committed_at IS NOT NULL))
);
-- An order uses a programme at most once, and a voucher is on at most one live order.
CREATE UNIQUE INDEX crm_voucher_redemptions_order_uq ON crm_voucher_redemptions (program_id, source_order_id)
  WHERE status <> 'released';
CREATE UNIQUE INDEX crm_voucher_redemptions_voucher_uq ON crm_voucher_redemptions (voucher_id)
  WHERE voucher_id IS NOT NULL AND status <> 'released';

---------------------------------------------------------------- Segments and campaigns
CREATE TABLE crm_segments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid NOT NULL,
  name         text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  description  text,
  rules        jsonb NOT NULL DEFAULT '{}',
  member_count int NOT NULL DEFAULT 0,
  refreshed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id)
);
CREATE UNIQUE INDEX crm_segments_name_uq ON crm_segments (merchant_id, lower(name));

-- Snapshot of the members at the last refresh, which is what a campaign sends to.
CREATE TABLE crm_segment_members (
  segment_id  uuid NOT NULL REFERENCES crm_segments(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES crm_customers(id),
  PRIMARY KEY (segment_id, customer_id)
);

CREATE TABLE crm_message_templates (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id            uuid NOT NULL,
  name                   text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  channel                text NOT NULL CHECK (channel IN ('whatsapp','email')),
  purpose                text NOT NULL CHECK (purpose IN ('transactional','marketing')),
  subject                text,
  body                   text NOT NULL CHECK (length(body) BETWEEN 1 AND 1024),
  provider_template_name text,                 -- WhatsApp template registered with Meta
  approval_status        text NOT NULL DEFAULT 'approved'
                           CHECK (approval_status IN ('draft','pending','approved','rejected')),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id),
  CHECK (channel <> 'email' OR subject IS NOT NULL)
);

CREATE TABLE crm_campaigns (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL,
  name               text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  segment_id         uuid NOT NULL,
  template_id        uuid NOT NULL,
  voucher_program_id uuid,
  holdout_percent    int NOT NULL DEFAULT 10 CHECK (holdout_percent BETWEEN 0 AND 50),
  attribution_days   int NOT NULL DEFAULT 7 CHECK (attribution_days BETWEEN 1 AND 60),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','sending','sent','cancelled')),
  scheduled_at       timestamptz,
  started_at         timestamptz,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id),
  FOREIGN KEY (merchant_id, segment_id) REFERENCES crm_segments(merchant_id, id),
  FOREIGN KEY (merchant_id, template_id) REFERENCES crm_message_templates(merchant_id, id),
  FOREIGN KEY (merchant_id, voucher_program_id) REFERENCES crm_voucher_programs(merchant_id, id),
  CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL)
);

CREATE TABLE crm_automations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL,
  name               text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  trigger            text NOT NULL CHECK (trigger IN ('first_order','birthday','inactive','points_expiring','tier_upgraded')),
  days               int NOT NULL DEFAULT 0 CHECK (days BETWEEN 0 AND 365),   -- inactive after / notice before
  template_id        uuid NOT NULL,
  voucher_program_id uuid,
  cooldown_days      int NOT NULL DEFAULT 30 CHECK (cooldown_days BETWEEN 0 AND 365),
  is_active          boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id),
  FOREIGN KEY (merchant_id, template_id) REFERENCES crm_message_templates(merchant_id, id),
  FOREIGN KEY (merchant_id, voucher_program_id) REFERENCES crm_voucher_programs(merchant_id, id)
);

-- Every message CRM decided to send, including the ones it held back (no consent, holdout group).
CREATE TABLE crm_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id         uuid NOT NULL,
  customer_id         uuid NOT NULL,
  campaign_id         uuid REFERENCES crm_campaigns(id),
  automation_id       uuid REFERENCES crm_automations(id),
  template_id         uuid NOT NULL REFERENCES crm_message_templates(id),
  channel             text NOT NULL CHECK (channel IN ('whatsapp','email')),
  purpose             text NOT NULL CHECK (purpose IN ('transactional','marketing')),
  to_address          text,
  body                text,
  voucher_id          uuid REFERENCES crm_vouchers(id),
  dedupe_key          text NOT NULL,
  status              text NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued','sent','delivered','read','failed','suppressed','holdout')),
  suppressed_reason   text,
  provider_message_id text,
  cost                bigint NOT NULL DEFAULT 0,
  attempts            int NOT NULL DEFAULT 0,
  error               text,
  send_after          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id),
  UNIQUE (merchant_id, dedupe_key),
  CHECK (campaign_id IS NULL OR automation_id IS NULL),
  CHECK ((status = 'suppressed') = (suppressed_reason IS NOT NULL))
);
CREATE INDEX crm_messages_due ON crm_messages (send_after) WHERE status = 'queued';
CREATE INDEX crm_messages_campaign ON crm_messages (campaign_id) WHERE campaign_id IS NOT NULL;
CREATE INDEX crm_messages_customer ON crm_messages (customer_id, created_at DESC);
CREATE UNIQUE INDEX crm_messages_provider_uq ON crm_messages (channel, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

---------------------------------------------------------------- Behaviour and recommendations
CREATE TABLE crm_tracking_sessions (
  id            uuid PRIMARY KEY,                     -- generated by the browser or kiosk
  merchant_id   uuid NOT NULL,
  anonymous_id  text,                                 -- NULL on a kiosk: a shared screen keeps no identity
  customer_id   uuid,
  store_id      uuid,
  source        text NOT NULL CHECK (source IN ('web','qr_table','kiosk','console','aggregator','pos')),
  device_id     uuid,
  identified_by text CHECK (identified_by IN ('member_qr','phone_otp','phone_typed','email_typed','receipt_phone','staff','none')),
  started_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  ended_reason  text CHECK (ended_reason IN ('order_paid','cancelled','idle_timeout')),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id),
  CHECK (source <> 'kiosk' OR anonymous_id IS NULL)
);
CREATE INDEX crm_tracking_sessions_anonymous ON crm_tracking_sessions (merchant_id, anonymous_id) WHERE anonymous_id IS NOT NULL;

CREATE TABLE crm_behavior_events (
  id           bigserial PRIMARY KEY,
  merchant_id  uuid NOT NULL,
  session_id   uuid NOT NULL REFERENCES crm_tracking_sessions(id),
  customer_id  uuid,
  event_type   text NOT NULL CHECK (event_type IN
                 ('menu_view','category_view','dish_view','search','cart_add','cart_remove',
                  'option_select','offer_click','offer_dismiss','checkout_start')),
  dish_id      uuid,
  category_id  uuid,
  store_id     uuid,
  search_query text CHECK (length(search_query) <= 100),
  properties   jsonb NOT NULL DEFAULT '{}',
  occurred_at  timestamptz NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_behavior_events_merchant_time ON crm_behavior_events (merchant_id, occurred_at);
CREATE INDEX crm_behavior_events_customer ON crm_behavior_events (customer_id, occurred_at) WHERE customer_id IS NOT NULL;
CREATE INDEX crm_behavior_events_session ON crm_behavior_events (session_id);

-- Scores computed by the nightly job from orders and behaviour.
CREATE TABLE crm_customer_affinities (
  merchant_id uuid NOT NULL,
  customer_id uuid NOT NULL REFERENCES crm_customers(id),
  dish_id     uuid NOT NULL,
  score       numeric(10,4) NOT NULL,
  order_count int NOT NULL DEFAULT 0,          -- completed orders that contained the dish
  usual_options uuid[] NOT NULL DEFAULT '{}',  -- the customization options chosen most often
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, dish_id)
);

CREATE TABLE crm_item_affinities (
  merchant_id     uuid NOT NULL,
  dish_id         uuid NOT NULL,
  related_dish_id uuid NOT NULL,
  pair_count      int  NOT NULL CHECK (pair_count > 0),
  confidence      numeric(6,4) NOT NULL,       -- share of orders with dish_id that also had related_dish_id
  lift            numeric(8,4) NOT NULL,
  computed_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, dish_id, related_dish_id),
  CHECK (dish_id <> related_dish_id)
);

-- Upsell, bundle and cross-sell rules set by the merchant.
CREATE TABLE crm_offer_rules (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id         uuid NOT NULL,
  name                text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  offer_type          text NOT NULL CHECK (offer_type IN ('upsize','bundle','cross_sell','add_on')),
  trigger_dish_id     uuid,                              -- NULL with no category = any cart
  trigger_category_id uuid,
  min_cart_total      bigint NOT NULL DEFAULT 0 CHECK (min_cart_total >= 0),
  offer_dish_id       uuid NOT NULL,
  offer_option_id     uuid,                              -- an upsize swaps a customization option
  headline            text NOT NULL CHECK (length(headline) BETWEEN 1 AND 80),
  special_price       bigint CHECK (special_price >= 0),
  placements          text[] NOT NULL DEFAULT '{cart}' CHECK (placements <@ ARRAY['dish','cart','checkout','kiosk_upsell']::text[]
                                                              AND cardinality(placements) > 0),
  sources             text[],                            -- NULL = every source (web, kiosk ...)
  priority            int NOT NULL DEFAULT 0,
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id),
  CHECK (trigger_dish_id IS NULL OR trigger_category_id IS NULL),
  CHECK (offer_type <> 'upsize' OR (offer_option_id IS NOT NULL AND trigger_dish_id IS NOT NULL))
);

-- Every recommendation shown, and what happened to it.
CREATE TABLE crm_offer_impressions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL,
  offer_rule_id   uuid,
  reco_source     text NOT NULL CHECK (reco_source IN ('rule','habit','pairing','popular')),
  session_id      uuid,
  customer_id     uuid,
  store_id        uuid,
  source          text,
  placement       text NOT NULL,
  dish_id         uuid NOT NULL,
  shown_at        timestamptz NOT NULL DEFAULT now(),
  outcome         text NOT NULL DEFAULT 'shown' CHECK (outcome IN ('shown','accepted','dismissed','purchased')),
  outcome_at      timestamptz,
  source_order_id uuid,
  added_revenue   bigint NOT NULL DEFAULT 0,
  FOREIGN KEY (merchant_id, offer_rule_id) REFERENCES crm_offer_rules(merchant_id, id)
);
CREATE INDEX crm_offer_impressions_rule ON crm_offer_impressions (offer_rule_id, shown_at);
CREATE INDEX crm_offer_impressions_session ON crm_offer_impressions (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX crm_offer_impressions_merchant ON crm_offer_impressions (merchant_id, shown_at);

---------------------------------------------------------------- Ordering side: tell CRM about orders
-- Any change to an order's status, payment status or customer, and any refund, puts one small row in
-- event_outbox. The relay reads the order's current state when it delivers the row, so rows can be
-- collapsed, replayed or delivered late without CRM applying anything twice.
CREATE FUNCTION crm_enqueue_order_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_order uuid; v_merchant uuid;
BEGIN
  IF TG_TABLE_NAME = 'refunds' THEN
    v_order := NEW.order_id;
    IF v_order IS NULL THEN RETURN NEW; END IF;
    SELECT merchant_id INTO v_merchant FROM orders WHERE id = v_order;
  ELSE
    v_order := NEW.id;
    v_merchant := NEW.merchant_id;
  END IF;
  INSERT INTO event_outbox (merchant_id, payload)
  VALUES (v_merchant, jsonb_build_object('type', 'order.changed', 'order_id', v_order));
  RETURN NEW;
END $$;

CREATE TRIGGER orders_crm_insert AFTER INSERT ON orders
  FOR EACH ROW EXECUTE FUNCTION crm_enqueue_order_changed();
CREATE TRIGGER orders_crm_update AFTER UPDATE OF status, payment_status, customer_id, customer_phone, customer_email ON orders
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status
                  OR OLD.payment_status IS DISTINCT FROM NEW.payment_status
                  OR OLD.customer_id IS DISTINCT FROM NEW.customer_id
                  OR OLD.customer_phone IS DISTINCT FROM NEW.customer_phone
                  OR OLD.customer_email IS DISTINCT FROM NEW.customer_email)
  EXECUTE FUNCTION crm_enqueue_order_changed();
CREATE TRIGGER refunds_crm AFTER INSERT OR UPDATE OF status ON refunds
  FOR EACH ROW EXECUTE FUNCTION crm_enqueue_order_changed();

CREATE INDEX event_outbox_due ON event_outbox (id) WHERE status IN ('queued','failed');
ALTER TABLE event_outbox ADD COLUMN last_error text, ADD COLUMN sent_at timestamptz;

---------------------------------------------------------------- Permissions
INSERT INTO permissions (code, module, description) VALUES
  ('crm.read', 'crm', 'Lihat pelanggan, poin, voucher dan laporan CRM'),
  ('crm.write', 'crm', 'Atur program poin, tier, voucher, segmen dan rekomendasi'),
  ('crm.campaign', 'crm', 'Buat dan kirim kampanye WhatsApp dan email'),
  ('crm.points_adjust', 'crm', 'Tambah atau kurangi poin pelanggan secara manual');

-- Owner roles already created get the new permissions; new Owner roles take every permission at sign-up.
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code
  FROM roles r CROSS JOIN permissions p
 WHERE r.is_system AND r.name = 'Owner' AND p.module = 'crm'
ON CONFLICT DO NOTHING;
