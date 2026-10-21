-- An email keeps what it was queued with (#539 PR 2). subject is the subject rendered at enqueue, so
-- editing a text in Studio never changes a message already in the queue, as the body already does.
-- reward is the voucher card an HTML email shows: {"sentence", "code", "summary"}, rendered at
-- enqueue from the voucher issued then. Both are null on WhatsApp rows and on rows queued before this
-- migration; dispatch then reads the template's subject and sends the email without a card, as before.
-- Additive: the previous app version ignores both columns (ADR-031).
ALTER TABLE crm_messages ADD COLUMN subject text, ADD COLUMN reward jsonb;
