-- When the kitchen got an item's ticket, apart from when the ticket was queued (#363, PM decision,
-- amending ADR-057 for #301). `order_items.kitchen_printed_at` is set when a kitchen ticket job is
-- queued: it guards against sending an item twice and decides whether a void asks "sudah dibuat?".
-- Queueing alone must not end the 2-minute window in which a cashier takes an item off, or cancels
-- the order, without a manager's PIN. `kitchen_sent_at` is set the first time a kitchen ticket that
-- carries the item goes to the printer (`printing`, a device claimed it) or is printed, or when a
-- cashier reprints the kitchen ticket by hand ("Cetak ulang dapur", set by the app).
--
-- `print_jobs.order_item_ids` names the top-level items a kitchen ticket carries, so the trigger knows
-- which items a job sent. Jobs queued before this migration, or by the previous app version during a
-- rolling deploy, carry none: their items are ended by the 2 minutes or by the order moving on.
--
-- Additive, and the previous app version ignores both columns. Items whose ticket was queued before
-- this migration are taken as sent, so an order open at deploy keeps the PIN it needed before.
ALTER TABLE order_items ADD COLUMN kitchen_sent_at timestamptz;
ALTER TABLE print_jobs ADD COLUMN order_item_ids uuid[];

UPDATE order_items SET kitchen_sent_at = kitchen_printed_at WHERE kitchen_printed_at IS NOT NULL AND depth = 0;

CREATE FUNCTION print_job_kitchen_sent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE order_items
     SET kitchen_sent_at = coalesce(NEW.claimed_at, NEW.printed_at, now())
   WHERE id = ANY (NEW.order_item_ids)
     AND order_id = NEW.order_id
     AND depth = 0
     AND kitchen_sent_at IS NULL;
  RETURN NULL;
END $$;

CREATE TRIGGER print_jobs_kitchen_sent AFTER INSERT OR UPDATE OF status ON print_jobs
  FOR EACH ROW
  WHEN (NEW.type = 'kitchen_ticket' AND NEW.status IN ('printing', 'printed') AND NEW.order_item_ids IS NOT NULL AND NEW.order_id IS NOT NULL)
  EXECUTE FUNCTION print_job_kitchen_sent();
