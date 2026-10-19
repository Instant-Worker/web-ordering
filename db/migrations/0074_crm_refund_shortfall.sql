-- A refund takes back the points its order earned, but never below 0 (R-STU-16-17, issue #370). The
-- points it could not take back, because they were already spent, are written to the member's points
-- history with the amount in the note. When nothing at all could be taken back, that row has 0 points,
-- which the ledger's checks refused: 0 is now allowed for a `reverse` row with a note, and nothing else.
-- The balance comes from the lots, so a 0-point row changes no balance and the ledger still sums to it.
-- Additive only: the previous app version never writes a 0-point row. No existing row changes (D9).
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'crm_point_transactions'::regclass
      AND c.contype = 'c'
      AND (
        pg_get_constraintdef(c.oid) ~ '\(points <> 0\)'
        OR pg_get_constraintdef(c.oid) ~ 'reverse.*points < 0'
      )
  LOOP
    EXECUTE format('ALTER TABLE crm_point_transactions DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE crm_point_transactions
  ADD CONSTRAINT crm_point_transactions_points_nonzero
    CHECK (points <> 0 OR (kind = 'reverse' AND note IS NOT NULL)),
  ADD CONSTRAINT crm_point_transactions_debit_sign
    CHECK (kind NOT IN ('redeem', 'expire', 'reverse') OR points < 0 OR (kind = 'reverse' AND points = 0));
