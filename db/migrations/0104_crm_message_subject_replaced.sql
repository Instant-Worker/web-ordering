-- An email promo whose subject names a reward goes out with another subject (PM CRM, 20 Oct; #676).
-- subject_replaced_from keeps the subject it was queued with, so the promo's result can say that the
-- subject was replaced and which word caused it. Null on every row sent as written. subject holds what
-- went out. Additive: the previous app version ignores the column (ADR-031).
ALTER TABLE crm_messages ADD COLUMN subject_replaced_from text;
