-- Whether anyone answered "sudah dibuat?" for a void (review of #222, ADR-057). `wasted` defaults to
-- false when the app sends no answer (an app from before #158), so a defaulted "not made" and a
-- cashier's real "not made" were the same row. `answer_defaulted` is true only for a void of food the
-- kitchen had a ticket for where neither the line nor the body said `wasted`; the owner's food cost
-- can then count those voids apart instead of trusting the default. Rows written before this
-- migration read false: which of them were answered is not known.
ALTER TABLE order_item_voids ADD COLUMN IF NOT EXISTS answer_defaulted boolean NOT NULL DEFAULT false;
