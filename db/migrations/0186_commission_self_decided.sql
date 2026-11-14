-- An owner may approve their own commission proposal (owner decision 2026-11-14, ADR-114). 0177 forbids any decision by the
-- proposer except a withdrawal, so the rule moves to a flag: a one-person decision is stored on the row, not only in the note.
ALTER TABLE commission_agreements ADD COLUMN self_decided boolean NOT NULL DEFAULT false;
ALTER TABLE commission_agreements DROP CONSTRAINT commission_agreements_check1;
ALTER TABLE commission_agreements ADD CONSTRAINT commission_agreements_decider_check
  CHECK (decided_by IS NULL OR decided_by <> proposed_by OR self_decided OR status = 'cancelled');
