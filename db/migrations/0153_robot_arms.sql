-- Kak Servi random split into three arms (ROB-06a, ADR-107). A web session is assigned once to control (no offers, no
-- button), core (ways 1, 2 and 8) or full (every active way), so the Hasil report (ROB-06b) can compare order value per arm.

-- The merchant's weights in percent. The default, everyone in "full", is no split: it is today's behaviour.
ALTER TABLE robot_settings
  ADD COLUMN arm_control_pct smallint NOT NULL DEFAULT 0 CHECK (arm_control_pct BETWEEN 0 AND 100),
  ADD COLUMN arm_core_pct    smallint NOT NULL DEFAULT 0 CHECK (arm_core_pct BETWEEN 0 AND 100),
  ADD COLUMN arm_full_pct    smallint NOT NULL DEFAULT 100 CHECK (arm_full_pct BETWEEN 0 AND 100),
  ADD CONSTRAINT robot_settings_arm_sum CHECK (arm_control_pct + arm_core_pct + arm_full_pct = 100);

-- One row per guest subject, written the first time the guest is assigned and never changed, so a later change of the
-- weights moves nobody. `subject_hash` is the keyed hash of the offer log, never the raw session id or number.
CREATE TABLE robot_arm_assignment (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid        NOT NULL REFERENCES merchants(id),
  channel       text        NOT NULL CHECK (channel IN ('web', 'wa')),
  subject_hash  text        NOT NULL CHECK (char_length(subject_hash) = 64),
  arm           text        NOT NULL CHECK (arm IN ('control', 'core', 'full')),
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, channel, subject_hash)
);

-- The arm an offer was shown under (never 'control': that arm sees none) and the arm of the guest who placed an order.
ALTER TABLE robot_offer_log ADD COLUMN arm text CHECK (arm IN ('core', 'full'));
ALTER TABLE orders ADD COLUMN robot_arm text CHECK (robot_arm IN ('control', 'core', 'full'));
