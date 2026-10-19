-- Ready suggestions (#400 unit 6, ADR-069): each night CRM looks for loyal customers who stopped
-- coming, birthdays this week and points about to expire, and prepares a whole promo the owner sends
-- in two taps. Additive only: the previous app version never reads this table.

CREATE TABLE crm_suggestions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id      uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('lapsed_loyal', 'birthday_week', 'points_expiring')),
  -- The Jakarta calendar day it was prepared for; one suggestion per kind per day.
  day              date NOT NULL,
  -- Who: segment rules (src/server/crm/segments.ts), and how many would receive it after consent,
  -- contact, the promo cap and the control group.
  rules            jsonb NOT NULL,
  audience         int NOT NULL CHECK (audience >= 0),
  -- In the group but kept back by the control group ("Ukur hasilnya"); shown under the count.
  held_out         int NOT NULL DEFAULT 0 CHECK (held_out >= 0),
  holdout_percent  int NOT NULL DEFAULT 10 CHECK (holdout_percent BETWEEN 0 AND 50),
  -- The control group is drawn with this seed, so the count shown is the count sent.
  holdout_seed     uuid NOT NULL DEFAULT gen_random_uuid(),
  -- The reward in integer rupiah (decision 6 of #400); null for a reminder without one.
  reward_amount    int CHECK (reward_amount IS NULL OR reward_amount > 0),
  reward_min_spend int CHECK (reward_min_spend IS NULL OR reward_min_spend >= 0),
  reward_valid_days int CHECK (reward_valid_days IS NULL OR reward_valid_days BETWEEN 1 AND 90),
  -- sent: a promo went out (campaign_id); reminding: "Ingatkan" turned on the points reminder.
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'sent', 'reminding', 'dismissed', 'expired')),
  campaign_id      uuid,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id),
  UNIQUE (merchant_id, kind, day),
  FOREIGN KEY (merchant_id, campaign_id) REFERENCES crm_campaigns (merchant_id, id),
  CHECK (status <> 'sent' OR campaign_id IS NOT NULL)
);

CREATE INDEX crm_suggestions_open ON crm_suggestions (merchant_id, expires_at) WHERE status = 'open';
