-- The shift summary reads each payment's refunds by `refunds.payment_id`, split by status, once per
-- payment row of a shift (QA round 1, review of #312). 0001 left the column unindexed.
CREATE INDEX IF NOT EXISTS refunds_payment ON refunds (payment_id, status);
