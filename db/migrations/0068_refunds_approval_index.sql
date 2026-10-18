-- The manager approval log in Studio (#299, ADR-057) reads each approval's refunds by
-- `refunds.approval_id`, once per row on every order and shift page. 0047 added the column with no
-- index (review of #306). Partial: refunds from before 0047 carry none.
CREATE INDEX IF NOT EXISTS refunds_approval ON refunds (approval_id) WHERE approval_id IS NOT NULL;
