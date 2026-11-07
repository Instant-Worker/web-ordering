-- Kak Servi settings (ROB-01b, ADR-107). Nothing is on by default: the web switch is off for every store and the
-- offer level is off for every merchant. A merchant with no row reads the defaults below.

-- One row per merchant: the name guests see, and how far the assistant may offer an extra dish.
CREATE TABLE robot_settings (
  merchant_id  uuid        PRIMARY KEY REFERENCES merchants(id),
  display_name text        NOT NULL DEFAULT 'Kak Servi' CHECK (char_length(display_name) BETWEEN 1 AND 30),
  offer_level  text        NOT NULL DEFAULT 'off' CHECK (offer_level IN ('off', 'soft', 'active')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- The web chat switch per branch.
CREATE TABLE robot_store_settings (
  merchant_id uuid        NOT NULL REFERENCES merchants(id),
  store_id    uuid        NOT NULL REFERENCES stores(id),
  web_enabled boolean     NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, store_id)
);

-- Categories whose dishes Kak Servi never offers.
CREATE TABLE robot_offer_excluded_categories (
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  category_id uuid NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (merchant_id, category_id)
);
