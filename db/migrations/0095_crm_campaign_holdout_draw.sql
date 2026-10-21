-- The comparison group is drawn once, when a promo starts sending (#587 item 5, PM decision). The draw
-- writes the held-out customers' rows to crm_messages and stamps this column in the same transaction,
-- so a send that resumes in a later tick never draws again. Null on campaigns that started before it:
-- those keep the per-customer hash they started with. Additive for the previous app version (ADR-031).
ALTER TABLE crm_campaigns ADD COLUMN holdout_drawn_at timestamptz;
