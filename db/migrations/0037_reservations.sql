-- Table reservations (issue #123, ADR-046). A store switches them on in Servana Studio; guests book a
-- time from Servana Order and get a cancel link; Servana Counter lists the day's bookings and marks
-- each guest arrived or no-show. Additive: every store starts switched off, and the previous app
-- version neither reads these tables nor forwards their live topic.

-- One row per store that has opened the reservation settings. Bookings at a store lock this row, so
-- two guests taking the last seats queue behind each other instead of both getting them.
CREATE TABLE store_reservation_settings (
  store_id              uuid PRIMARY KEY,
  merchant_id           uuid NOT NULL REFERENCES merchants(id),
  enabled               boolean NOT NULL DEFAULT false,
  slot_minutes          int  NOT NULL DEFAULT 30  CHECK (slot_minutes IN (15, 30, 60)),
  duration_minutes      int  NOT NULL DEFAULT 90  CHECK (duration_minutes BETWEEN 15 AND 480),
  -- per_slot: at most guests_per_slot people seated at any moment; per_table: each booking gets one
  -- free table with enough seats (dining_tables.capacity).
  capacity_mode         text NOT NULL DEFAULT 'per_slot' CHECK (capacity_mode IN ('per_slot', 'per_table')),
  guests_per_slot       int  CHECK (guests_per_slot BETWEEN 1 AND 1000),
  max_party_size        int  NOT NULL DEFAULT 8   CHECK (max_party_size BETWEEN 1 AND 100),
  max_days_ahead        int  NOT NULL DEFAULT 30  CHECK (max_days_ahead BETWEEN 0 AND 90),
  -- A guest may cancel from the link until this many minutes before the booking starts.
  cancel_before_minutes int  NOT NULL DEFAULT 120 CHECK (cancel_before_minutes BETWEEN 0 AND 10080),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id),
  CHECK (capacity_mode <> 'per_slot' OR guests_per_slot IS NOT NULL)
);

-- When a booking may start, per weekday (1 = Monday). A close time before the open time runs past
-- midnight, as in store_hours. No rows means no time can be booked.
CREATE TABLE store_reservation_hours (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES store_reservation_settings(store_id),
  day_of_week int  NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  open_time   time NOT NULL,
  close_time  time NOT NULL,
  CHECK (open_time <> close_time)
);
CREATE INDEX store_reservation_hours_store ON store_reservation_hours (store_id);

CREATE TABLE reservations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id       uuid NOT NULL,
  store_id          uuid NOT NULL,
  table_id          uuid REFERENCES dining_tables(id),        -- per_table stores only
  starts_at         timestamptz NOT NULL,
  ends_at           timestamptz NOT NULL,
  local_date        date NOT NULL,                             -- the store's own date of starts_at
  party_size        int  NOT NULL CHECK (party_size BETWEEN 1 AND 100),
  guest_name        text NOT NULL CHECK (char_length(guest_name) BETWEEN 1 AND 80),
  guest_phone       text NOT NULL CHECK (guest_phone ~ '^\+[1-9][0-9]{7,14}$'),
  status            text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'arrived', 'no_show', 'cancelled')),
  -- SHA-256 of the guest's cancel link token; the token itself is never stored.
  cancel_token_hash text NOT NULL UNIQUE,
  -- The deadline promised when the guest booked; a later change in Studio does not move it.
  cancel_until      timestamptz NOT NULL,
  idempotency_key   uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  cancelled_at      timestamptz,
  cancelled_by      text CHECK (cancelled_by IN ('guest', 'staff')),
  marked_at         timestamptz,                               -- arrived or no-show, from Counter
  marked_by         uuid REFERENCES memberships(id),
  marked_device_id  uuid REFERENCES ordering_devices(id),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id),
  UNIQUE (store_id, idempotency_key),
  CHECK (ends_at > starts_at),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL)),
  CHECK ((status IN ('arrived', 'no_show')) = (marked_at IS NOT NULL))
);
CREATE INDEX reservations_store_day ON reservations (store_id, local_date, starts_at);
CREATE INDEX reservations_store_time ON reservations (store_id, starts_at) WHERE status IN ('booked', 'arrived');

-- Counter hears a new, cancelled or marked booking at once (ADR-027).
CREATE TRIGGER reservations_counter_event
  AFTER INSERT OR UPDATE ON reservations
  FOR EACH ROW EXECUTE FUNCTION notify_counter_event('reservations');
