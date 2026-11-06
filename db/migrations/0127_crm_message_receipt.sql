-- A struk email keeps the order's detail it was queued with (lines, totals, link), as a voucher email keeps
-- its code card in reward (0094). Rendered into HTML and text at send time; a later menu change never
-- alters a struk already queued. Null on every other row. Additive: the previous app version ignores it (ADR-031).
ALTER TABLE crm_messages ADD COLUMN receipt jsonb;
