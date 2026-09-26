-- Servana Counter hears about new work within a second instead of on its next poll (ADR-027).
-- Changes that a Counter device acts on send a NOTIFY on the channel counter_events with the store and a
-- topic. The live server (src/server/counter/live.ts) LISTENs and tells that store's devices over
-- WebSocket, and each device then reads the change through the Counter API as before. The payload
-- carries no order or job data, so a lost or duplicated notification never changes what prints.
-- Notifications are sent when the transaction commits, and identical ones in a transaction are sent once.

CREATE FUNCTION notify_counter_event() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  row_store uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    row_store := OLD.store_id;
  ELSE
    row_store := NEW.store_id;
  END IF;
  PERFORM pg_notify('counter_events', json_build_object('storeId', row_store, 'topic', TG_ARGV[0])::text);
  RETURN NULL;
END;
$$;

-- A job to print, a job moved to another printer, or a job finished or waiting for a person.
-- Claims (status 'printing') are left out: only the device that claimed the job cares.
CREATE TRIGGER print_jobs_counter_event
  AFTER INSERT ON print_jobs
  FOR EACH ROW EXECUTE FUNCTION notify_counter_event('print');
CREATE TRIGGER print_jobs_counter_event_update
  AFTER UPDATE OF status, printer_id ON print_jobs
  FOR EACH ROW
  WHEN (NEW.status <> 'printing' AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.printer_id IS DISTINCT FROM NEW.printer_id))
  EXECUTE FUNCTION notify_counter_event('print');

-- New orders and changes to them (payment, status, items) from any source: Counter, Servana Order, partners.
CREATE TRIGGER orders_counter_event
  AFTER INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION notify_counter_event('orders');

-- Tables opened, bills requested, tables closed.
CREATE TRIGGER table_sessions_counter_event
  AFTER INSERT OR UPDATE ON table_sessions
  FOR EACH ROW EXECUTE FUNCTION notify_counter_event('tables');

-- Printers that cannot confirm a print (most plain ESC/POS printers) can count "every byte was written and
-- flushed" as printed. Without it every ticket on such a printer waits for the cashier to say whether it
-- came out. The printer's status is still read before sending, so a job is never sent to a printer
-- that is out of paper or open.
ALTER TABLE printers ADD COLUMN accept_unconfirmed boolean NOT NULL DEFAULT false;
UPDATE printers SET accept_unconfirmed = true WHERE driver = 'escpos';
