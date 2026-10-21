-- The comparison group is drawn once, when a promo starts sending (#587 item 5, PM decision). The draw
-- writes the held-out customers' rows to crm_messages and stamps this column in the same transaction,
-- so a send that resumes in a later tick never draws again. Null on campaigns that started before it:
-- those keep the per-customer hash they started with. Additive for the previous app version (ADR-031).
ALTER TABLE crm_campaigns ADD COLUMN holdout_drawn_at timestamptz;

-- When WhatsApp could not send at all: no sender configured, or the session disconnected (#593, PM
-- CRM option A). A queued promo expires after 24 hours of such time, not 24 hours on the clock, so a
-- promo the daily limit holds back keeps going. One open row (ended_at null) while it lasts; the CRM
-- tick opens and closes it. Deployment-wide like crm_whatsapp_senders: no merchant data. Time is
-- recorded only while the tick runs: a worker outage during a WhatsApp outage is not counted, so a
-- promo can outlive its 24 hours by that long. This is not a wall clock.
CREATE TABLE crm_whatsapp_offline_periods (
  id bigserial PRIMARY KEY,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  CONSTRAINT crm_whatsapp_offline_periods_order CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX crm_whatsapp_offline_periods_open_uq ON crm_whatsapp_offline_periods ((true)) WHERE ended_at IS NULL;
