-- Operating costs for profit and loss (#151, ADR-052). The owner records what a store spends besides
-- ingredients (rent, salaries, utilities, marketing, other), monthly or once, in integer rupiah. A cost
-- without a store is a head-office cost ("biaya pusat"): it shows only in the all-stores column, for
-- staff who may see every store. A monthly cost is prorated per day by `src/lib/pnl/proration.ts`.

CREATE TABLE operating_costs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  store_id    uuid,
  category    text NOT NULL CHECK (category IN ('rent', 'salaries', 'utilities', 'marketing', 'other')),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 120),
  amount      bigint NOT NULL CHECK (amount > 0 AND amount <= 100000000000),
  recurrence  text NOT NULL CHECK (recurrence IN ('monthly', 'once')),
  -- once: the day it was spent; monthly: the first day it applies.
  starts_on   date NOT NULL,
  -- monthly only: the last day it applies, null while it runs on.
  ends_on     date,
  created_by  uuid REFERENCES memberships(id) ON DELETE SET NULL,
  updated_by  uuid REFERENCES memberships(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id) ON DELETE CASCADE,
  CHECK (recurrence = 'monthly' OR ends_on IS NULL),
  CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX operating_costs_merchant ON operating_costs (merchant_id, store_id) WHERE deleted_at IS NULL;

-- Recording costs is its own permission; staff who read reports (Owner, Manajer toko) get it.
INSERT INTO permissions (code, module, description) VALUES
  ('expense.manage', 'report', 'Catat biaya operasional');

INSERT INTO role_permissions (role_id, permission_code)
SELECT role_id, 'expense.manage' FROM role_permissions WHERE permission_code = 'report.read'
ON CONFLICT DO NOTHING;
