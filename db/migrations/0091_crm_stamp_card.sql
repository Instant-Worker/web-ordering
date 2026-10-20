-- Kartu stempel digital (#405, ADR-075): a second mode of the points programme. One stamp per
-- completed order at or above a minimum spend; a full card issues a free-item voucher by itself.
-- A stamp is one unit in the same ledger as points, so expiry, refunds and holds stay the same code.
-- Additive only: every existing programme keeps mode 'points', and the previous app version ignores
-- the new columns (DEFAULTS RULE: no stored setting is rewritten here).
ALTER TABLE crm_programs DROP CONSTRAINT crm_programs_mode_check;
ALTER TABLE crm_programs
  ADD CONSTRAINT crm_programs_mode_check CHECK (mode IN ('points', 'stamps')),
  -- Rupiah of an order's counted spend (after refunds) that earns its one stamp.
  ADD COLUMN stamp_min_spend bigint NOT NULL DEFAULT 15000 CHECK (stamp_min_spend BETWEEN 0 AND 10000000),
  -- Stamps on one card: "beli 9 gratis 1".
  ADD COLUMN stamps_per_card int NOT NULL DEFAULT 9 CHECK (stamps_per_card BETWEEN 3 AND 20),
  -- The hidden free-item voucher programme a full card issues from; null until the owner picks the item.
  ADD COLUMN stamp_reward_program_id uuid,
  ADD CONSTRAINT crm_programs_stamp_reward_fk FOREIGN KEY (merchant_id, stamp_reward_program_id) REFERENCES crm_voucher_programs (merchant_id, id);

-- The mode an order earned in. A switch between modes happens only with every balance at 0, but an
-- older order can still be refunded or moved afterwards; it must never take back stamps for points it
-- earned, or earn a stamp for an order from points mode. Null = before this migration, so points.
ALTER TABLE crm_orders ADD COLUMN earned_in text CHECK (earned_in IN ('points', 'stamps'));

-- A starter-pack run records the mode it set up (0081); the stamp preset is a run too.
ALTER TABLE crm_setup_runs DROP CONSTRAINT crm_setup_runs_mode_check;
ALTER TABLE crm_setup_runs ADD CONSTRAINT crm_setup_runs_mode_check CHECK (mode IN ('points', 'stamps'));

-- A mode switch before the first save takes back hidden points with an `adjust` entry, "Program
-- diganti sebelum dimulai" (PM CRM, #405). The system writes it, so it may have no staff member when a
-- platform admin saves; such an entry is told apart by its key. The `program-switch:` prefix is reserved
-- for `clearForModeSwitch` (src/server/crm/program.ts): never reuse it for an adjust a person makes. Every other `adjust` still needs the
-- staff member and a note. The constraint is found by its definition, as in 0074.
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'crm_point_transactions'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ~ 'adjust.*created_by IS NOT NULL'
  LOOP
    EXECUTE format('ALTER TABLE crm_point_transactions DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE crm_point_transactions
  ADD CONSTRAINT crm_point_transactions_adjust_by
    CHECK (kind <> 'adjust' OR (note IS NOT NULL AND (created_by IS NOT NULL OR idempotency_key LIKE 'program-switch:%')));
