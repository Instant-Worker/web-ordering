-- Guests at a table call a waiter or ask for the bill from Servana Order; Servana Counter lists the
-- requests and staff mark them done (issue #103, ADR-040). Additive: both switches start off, and the
-- previous app version neither reads the table nor forwards its live topic.

-- Per store, on the dine-in channel only: whether table-QR guests may send each request.
ALTER TABLE store_channels
  ADD COLUMN call_waiter_enabled  boolean NOT NULL DEFAULT false,
  ADD COLUMN request_bill_enabled boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT store_channels_table_service_dine_in
    CHECK (channel = 'dine_in' OR NOT (call_waiter_enabled OR request_bill_enabled));

CREATE TABLE table_service_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL REFERENCES merchants(id),
  store_id           uuid NOT NULL REFERENCES stores(id),
  table_id           uuid NOT NULL REFERENCES dining_tables(id),
  table_session_id   uuid REFERENCES table_sessions(id),      -- the open bill when the bill was asked for
  type               text NOT NULL CHECK (type IN ('call_waiter','request_bill')),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  request_count      int  NOT NULL DEFAULT 1 CHECK (request_count >= 1),  -- the guest asked again while it was open
  requested_at       timestamptz NOT NULL DEFAULT now(),
  last_requested_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at        timestamptz,
  resolved_by        uuid REFERENCES memberships(id),
  resolved_device_id uuid REFERENCES ordering_devices(id),
  CHECK ((status = 'done') = (resolved_at IS NOT NULL))
);
-- Asking again while a request of that type is still open adds to it instead of ringing twice.
CREATE UNIQUE INDEX table_service_requests_one_open ON table_service_requests (table_id, type) WHERE status = 'open';
CREATE INDEX table_service_requests_store_open ON table_service_requests (store_id, requested_at) WHERE status = 'open';

-- Counter hears a new, repeated or finished request at once (ADR-027).
CREATE TRIGGER table_service_requests_counter_event
  AFTER INSERT OR UPDATE ON table_service_requests
  FOR EACH ROW EXECUTE FUNCTION notify_counter_event('service');
