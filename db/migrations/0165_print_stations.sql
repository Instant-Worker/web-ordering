-- Servana Kasir (KSR-02, ADR-110, issue #1144): the store prints by station, and each device decides
-- what it prints.
--
-- A station is a place that prints ("Kasir", "Dapur", "Bar"), per store. A category or a dish is
-- assigned to stations; a device holds the stations it prints for. A kitchen ticket is a job for one
-- station and one device, so a station held by two devices prints twice on purpose. Which physical
-- printer prints it, paper size, copies and the drawer are the device's own setting, not the server's.
--
-- This migration drops tables (printers, print_routes) and the open print queue. No device is active
-- (owner, 2026-11-08), so nothing is migrated: the old rows are not carried over. The owner's approval
-- card is in the PR. `ordering_devices.pairing_code` and `pairing_expires_at` stay: the kitchen
-- display (KDS) pairs with them.

---------------------------------------------------------------- Stations
CREATE TABLE print_stations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  store_id    uuid NOT NULL REFERENCES stores(id),
  name        text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 40),
  -- The station for customer receipts, bills, table QR, shift reports, and for items that have no
  -- station ("TANPA STATION"). A store has exactly one active.
  is_cashier  boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, store_id)
);
CREATE UNIQUE INDEX print_stations_name_uq ON print_stations (store_id, lower(btrim(name))) WHERE is_active;
CREATE UNIQUE INDEX print_stations_cashier_uq ON print_stations (store_id) WHERE is_cashier AND is_active;

-- Every store has its Kasir station from the day it exists; the others (Dapur, Bar) are Studio's to add.
INSERT INTO print_stations (merchant_id, store_id, name, is_cashier) SELECT merchant_id, id, 'Kasir', true FROM stores;

CREATE FUNCTION stores_default_print_station() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO print_stations (merchant_id, store_id, name, is_cashier) VALUES (NEW.merchant_id, NEW.id, 'Kasir', true);
  RETURN NULL;
END $$;
CREATE TRIGGER stores_default_print_station AFTER INSERT ON stores
  FOR EACH ROW EXECUTE FUNCTION stores_default_print_station();

---------------------------------------------------------------- Assignment: category, with a dish override
-- A dish with rows of its own goes to those stations only; otherwise it goes to the stations of its
-- categories. A dish may go to several stations. Neither: it has no station.
CREATE TABLE print_station_routes (
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  store_id    uuid NOT NULL REFERENCES stores(id),
  station_id  uuid NOT NULL,
  category_id uuid REFERENCES categories(id) ON DELETE CASCADE,
  dish_id     uuid REFERENCES dishes(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (station_id, store_id) REFERENCES print_stations (id, store_id) ON DELETE CASCADE,
  CHECK ((category_id IS NULL) <> (dish_id IS NULL))
);
CREATE UNIQUE INDEX print_station_routes_category_uq ON print_station_routes (station_id, category_id) WHERE category_id IS NOT NULL;
CREATE UNIQUE INDEX print_station_routes_dish_uq ON print_station_routes (station_id, dish_id) WHERE dish_id IS NOT NULL;
CREATE INDEX print_station_routes_store_category ON print_station_routes (store_id, category_id) WHERE category_id IS NOT NULL;
CREATE INDEX print_station_routes_store_dish ON print_station_routes (store_id, dish_id) WHERE dish_id IS NOT NULL;

---------------------------------------------------------------- Stations a device holds
-- Set by the device (a manager pairs it to stations in the app). The store of the device and of the
-- station must be the same.
ALTER TABLE ordering_devices ADD UNIQUE (id, store_id);
CREATE TABLE device_print_stations (
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  store_id    uuid NOT NULL REFERENCES stores(id),
  device_id   uuid NOT NULL,
  station_id  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, station_id),
  FOREIGN KEY (device_id, store_id) REFERENCES ordering_devices (id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (station_id, store_id) REFERENCES print_stations (id, store_id) ON DELETE CASCADE
);
CREATE INDEX device_print_stations_station ON device_print_stations (station_id);

---------------------------------------------------------------- Stations of an item, read when the order is created
-- The stations of a dish now. Used for the snapshot below and for a routing preview.
CREATE FUNCTION print_stations_for_dish(p_store uuid, p_dish uuid) RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT array_agg(DISTINCT r.station_id ORDER BY r.station_id)
       FROM print_station_routes r JOIN print_stations s ON s.id = r.station_id AND s.is_active
      WHERE r.store_id = p_store AND r.dish_id = p_dish),
    (SELECT array_agg(DISTINCT r.station_id ORDER BY r.station_id)
       FROM print_station_routes r
       JOIN print_stations s ON s.id = r.station_id AND s.is_active
       JOIN category_dishes cd ON cd.category_id = r.category_id
      WHERE r.store_id = p_store AND cd.dish_id = p_dish),
    '{}'::uuid[]);
$$;

-- NULL: not read yet (an order from before this migration, resolved when its ticket is made).
-- An empty list: read, and the item has no station. A later change of the assignment does not touch
-- it, so a reprint or a void goes where the first ticket went. Options (depth > 0) carry none.
ALTER TABLE order_items ADD COLUMN print_station_ids uuid[];

CREATE FUNCTION order_items_snapshot_stations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.depth = 0 AND NEW.print_station_ids IS NULL THEN
    NEW.print_station_ids := print_stations_for_dish((SELECT store_id FROM orders WHERE id = NEW.order_id), NEW.dish_id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_items_snapshot_stations BEFORE INSERT ON order_items
  FOR EACH ROW EXECUTE FUNCTION order_items_snapshot_stations();

---------------------------------------------------------------- Print jobs: per station, per device
-- The queue of old jobs goes (they name printers that are gone); printed and cancelled history stays
-- without a station.
DELETE FROM print_jobs WHERE status IN ('queued', 'printing', 'failed', 'uncertain');

DROP TRIGGER print_jobs_counter_event_update ON print_jobs;
ALTER TABLE print_jobs DROP COLUMN printer_id;
ALTER TABLE print_jobs
  ADD COLUMN station_id        uuid REFERENCES print_stations(id),
  -- The device that prints it. NULL: no device held the station when the job was made; a device that
  -- holds the station may take it.
  ADD COLUMN target_device_id  uuid REFERENCES ordering_devices(id),
  -- One kitchen send per station and device: the same send again is the same job.
  ADD COLUMN dedupe_key        text,
  -- The "TANPA STATION" slip: items that had no station.
  ADD COLUMN is_unassigned     boolean NOT NULL DEFAULT false,
  ADD CHECK (station_id IS NOT NULL OR status IN ('printed', 'cancelled')),
  ADD CHECK (target_device_id IS NULL OR station_id IS NOT NULL);
CREATE UNIQUE INDEX print_jobs_dedupe_uq
  ON print_jobs (station_id, coalesce(target_device_id, '00000000-0000-0000-0000-000000000000'::uuid), dedupe_key)
  WHERE dedupe_key IS NOT NULL;
CREATE INDEX print_jobs_target_open ON print_jobs (target_device_id) WHERE status IN ('queued', 'printing', 'failed', 'uncertain');

CREATE TRIGGER print_jobs_counter_event_update
  AFTER UPDATE OF status, station_id, target_device_id ON print_jobs
  FOR EACH ROW
  WHEN (NEW.status <> 'printing' AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.target_device_id IS DISTINCT FROM NEW.target_device_id))
  EXECUTE FUNCTION notify_counter_event('print');

---------------------------------------------------------------- The old model
DROP TABLE print_routes;
DROP TABLE printers;
