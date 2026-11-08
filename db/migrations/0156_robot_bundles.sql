-- Kak Servi offer way 3, "paket hemat" (ROB-05b, ADR-107). The merchant names a menu item as the package and the 2 to 4 items it replaces.
-- The way keeps its own switch (`offer_ways_off`, `bundle` is already allowed by 0150) and its own rows in `robot_offer_log`.

CREATE TABLE robot_bundles (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id    uuid        NOT NULL REFERENCES merchants(id),
  bundle_dish_id uuid        NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, bundle_dish_id)
);

-- The items the package replaces. The package's price is the package item's own price in the menu; nothing is stored here.
CREATE TABLE robot_bundle_items (
  bundle_id uuid NOT NULL REFERENCES robot_bundles(id) ON DELETE CASCADE,
  dish_id   uuid NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  PRIMARY KEY (bundle_id, dish_id)
);

-- A merchant that saved its offer rules before this way existed keeps today's behaviour: the new way starts switched off.
UPDATE robot_settings
SET offer_ways_off = ARRAY(SELECT DISTINCT unnest(offer_ways_off || ARRAY['bundle']));
