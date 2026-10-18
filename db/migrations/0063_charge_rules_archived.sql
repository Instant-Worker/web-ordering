-- A charge rule that past orders were charged under is archived, never deleted (#138, ADR-061).
-- order_charges.charge_rule_id references charge_rules(id) with no ON DELETE action, so a used row
-- cannot be deleted. An archived row stays only as that history anchor: pricing, Studio and store copy
-- skip it. Archiving also switches the row off and moves its code aside (`<code>~<id>`), so a store with
-- an archived row follows the all-stores rule again, the code can be used for a new rule, and the
-- previous app version (which does not know this column) still never prices it: an inactive row whose
-- code no merchant rule has changes nothing. order_charges keeps its own code, name, rate and amount.
-- Additive only: no existing row changes.

ALTER TABLE charge_rules ADD COLUMN archived_at timestamptz;
ALTER TABLE charge_rules
  ADD CONSTRAINT charge_rules_archived_off CHECK (archived_at IS NULL OR NOT is_active);
