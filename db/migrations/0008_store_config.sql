-- Servana Studio store configuration (ADR-018).

-- The effective settings view gains every setting a store can override, so Servana Counter and the
-- server read one place. Columns are appended: CREATE OR REPLACE VIEW keeps the existing ones.
CREATE OR REPLACE VIEW effective_store_settings AS
SELECT s.id AS store_id,
  coalesce(ss.order_number_mode, ms.order_number_mode)     AS order_number_mode,
  coalesce(ss.queue_prefix, ms.queue_prefix)               AS queue_prefix,
  coalesce(ss.queue_reset, ms.queue_reset)                 AS queue_reset,
  coalesce(ss.business_day_cutoff, ms.business_day_cutoff) AS business_day_cutoff,
  coalesce(ss.payment_timeout_min, ms.payment_timeout_min) AS payment_timeout_min,
  coalesce(ss.accept_mode, ms.accept_mode)                 AS accept_mode,
  coalesce(ss.allow_guest, ms.allow_guest)                 AS allow_guest,
  coalesce(ss.require_phone, ms.require_phone)             AS require_phone,
  coalesce(ss.sold_out_display, ms.sold_out_display)       AS sold_out_display,
  coalesce(ss.web_ordering_mode, ms.web_ordering_mode)     AS web_ordering_mode,
  coalesce(ss.is_paused, false)                            AS is_paused,
  ms.max_modifier_depth,
  coalesce(ss.queue_start, ms.queue_start)                 AS queue_start,
  coalesce(ss.accept_timeout_min, ms.accept_timeout_min)   AS accept_timeout_min,
  coalesce(ss.customer_can_cancel, ms.customer_can_cancel) AS customer_can_cancel,
  coalesce(ss.default_prep_min, ms.default_prep_min)       AS default_prep_min,
  coalesce(ss.max_orders_per_slot, ms.max_orders_per_slot) AS max_orders_per_slot,
  coalesce(ss.slot_min, ms.slot_min)                       AS slot_min,
  coalesce(ss.last_order_before_close_min, ms.last_order_before_close_min) AS last_order_before_close_min,
  coalesce(ss.require_otp, ms.require_otp)                 AS require_otp,
  coalesce(ss.require_name, ms.require_name)               AS require_name,
  coalesce(ss.require_email, ms.require_email)             AS require_email,
  coalesce(ss.allow_item_notes, ms.allow_item_notes)       AS allow_item_notes,
  coalesce(ss.max_qty_per_item, ms.max_qty_per_item)       AS max_qty_per_item,
  coalesce(ss.receipt_channel, ms.receipt_channel)         AS receipt_channel,
  coalesce(ss.receipt_footer, ms.receipt_footer)           AS receipt_footer,
  coalesce(ss.notify_sound, ms.notify_sound)               AS notify_sound,
  ms.tracking_consent_required,
  ss.paused_until
FROM stores s
JOIN merchant_settings ms ON ms.merchant_id = s.merchant_id
LEFT JOIN store_settings ss ON ss.store_id = s.id;

-- Store codes appear in takeaway links; keep them to letters, digits, - and _.
ALTER TABLE stores ADD CONSTRAINT stores_code_format CHECK (code ~ '^[A-Za-z0-9_-]{1,32}$');

-- Opening hours: one row per range, several ranges a day allowed, never overlapping (checked in code).
CREATE INDEX store_hours_store ON store_hours (store_id, day_of_week);
