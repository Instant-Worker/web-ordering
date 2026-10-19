-- Daily summary: who a recipient number belongs to (issue #247, ADR-054). A staff member who adds their
-- own number links it to their membership, so they can stop or rejoin it themselves, and the owner's
-- number (the one linked to the Owner membership) can be removed only by the owner. Numbers typed for
-- someone else keep membership_id NULL. A nullable column with no default: the previous app version
-- keeps working while this applies.

ALTER TABLE owner_summary_recipients ADD COLUMN membership_id uuid;
ALTER TABLE owner_summary_recipients
  ADD CONSTRAINT owner_summary_recipients_membership_fk FOREIGN KEY (merchant_id, membership_id) REFERENCES memberships (merchant_id, id);
-- One own number per staff member at a time.
CREATE UNIQUE INDEX owner_summary_recipients_membership_uq ON owner_summary_recipients (merchant_id, membership_id)
  WHERE removed_at IS NULL AND membership_id IS NOT NULL;
