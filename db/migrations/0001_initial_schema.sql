-- Baseline schema, copied from the approved plan (project file web-ordering/schema.sql, 2026-09-26).
-- Plan: https://claude.ai/artifact/AKz8FURUXvSTzN5Px1m6KK
-- Do not edit after it has been applied anywhere; add a new migration instead.

-- Web Ordering: skema lengkap (draf, PostgreSQL 16)
-- Semua nominal uang = bigint Rupiah.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Enum sebagai text + CHECK, supaya mudah ditambah tanpa ALTER TYPE.

---------------------------------------------------------------- 1. Akun & akses
CREATE TABLE merchants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  slug        text NOT NULL UNIQUE,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

CREATE TABLE stores (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  code        text NOT NULL,
  name        text NOT NULL,
  address     text,
  phone       text,
  lat         numeric(9,6),
  lng         numeric(9,6),
  timezone    text NOT NULL DEFAULT 'Asia/Jakarta',
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (merchant_id, code),
  UNIQUE (merchant_id, id)                -- untuk FK komposit (cegah data lintas merchant)
);

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL UNIQUE,
  password_hash     text,
  full_name         text NOT NULL,
  is_platform_admin boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE permissions (
  code        text PRIMARY KEY,           -- 'order.refund', diisi sistem
  module      text NOT NULL,
  description text NOT NULL
);

CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  name        text NOT NULL,
  is_system   boolean NOT NULL DEFAULT false,
  UNIQUE (merchant_id, name),
  UNIQUE (merchant_id, id)
);

CREATE TABLE role_permissions (
  role_id         uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code text NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE memberships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  role_id     uuid NOT NULL,
  pin_hash    text,
  status      text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','disabled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, merchant_id),
  UNIQUE (merchant_id, id),
  FOREIGN KEY (merchant_id, role_id) REFERENCES roles(merchant_id, id)
);

-- Tidak ada baris = boleh semua cabang.
CREATE TABLE membership_stores (
  membership_id uuid NOT NULL,
  merchant_id   uuid NOT NULL,
  store_id      uuid NOT NULL,
  PRIMARY KEY (membership_id, store_id),
  FOREIGN KEY (merchant_id, membership_id) REFERENCES memberships(merchant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id)
);

---------------------------------------------------------------- 6. Config (default merchant, override cabang)
CREATE TABLE merchant_settings (
  merchant_id                 uuid PRIMARY KEY REFERENCES merchants(id),
  order_number_mode           text    NOT NULL DEFAULT 'queue' CHECK (order_number_mode IN ('queue','table','name')),
  queue_prefix                text    NOT NULL DEFAULT 'A',
  queue_start                 int     NOT NULL DEFAULT 1,
  queue_reset                 text    NOT NULL DEFAULT 'daily' CHECK (queue_reset IN ('daily','never')),
  business_day_cutoff         time    NOT NULL DEFAULT '04:00',
  payment_timeout_min         int     NOT NULL DEFAULT 15 CHECK (payment_timeout_min > 0),
  accept_mode                 text    NOT NULL DEFAULT 'auto' CHECK (accept_mode IN ('auto','manual')),
  accept_timeout_min          int     NOT NULL DEFAULT 5,
  customer_can_cancel         boolean NOT NULL DEFAULT true,
  default_prep_min            int     NOT NULL DEFAULT 15,
  max_orders_per_slot         int,
  slot_min                    int     NOT NULL DEFAULT 15,
  last_order_before_close_min int     NOT NULL DEFAULT 30,
  allow_guest                 boolean NOT NULL DEFAULT true,
  require_phone               boolean NOT NULL DEFAULT true,
  require_otp                 boolean NOT NULL DEFAULT false,
  require_name                boolean NOT NULL DEFAULT true,
  require_email               boolean NOT NULL DEFAULT false,
  sold_out_display            text    NOT NULL DEFAULT 'show_disabled' CHECK (sold_out_display IN ('hide','show_disabled')),
  allow_item_notes            boolean NOT NULL DEFAULT true,
  max_qty_per_item            int     NOT NULL DEFAULT 20,
  receipt_channel             text    NOT NULL DEFAULT 'whatsapp' CHECK (receipt_channel IN ('none','whatsapp','email')),
  receipt_footer              text,
  notify_sound                boolean NOT NULL DEFAULT true,
  tracking_consent_required   boolean NOT NULL DEFAULT true,
  max_modifier_depth          int     NOT NULL DEFAULT 5 CHECK (max_modifier_depth BETWEEN 1 AND 10),
  web_ordering_mode           text    NOT NULL DEFAULT 'order' CHECK (web_ordering_mode IN ('order','view_only')),  -- view_only = e-menu
  extra                       jsonb   NOT NULL DEFAULT '{}'
);

-- Kolom sama, semua nullable: NULL = ikut merchant_settings.
CREATE TABLE store_settings (
  store_id                    uuid PRIMARY KEY REFERENCES stores(id),
  order_number_mode           text CHECK (order_number_mode IN ('queue','table','name')),
  queue_prefix                text,
  queue_start                 int,
  queue_reset                 text CHECK (queue_reset IN ('daily','never')),
  business_day_cutoff         time,
  payment_timeout_min         int CHECK (payment_timeout_min > 0),
  accept_mode                 text CHECK (accept_mode IN ('auto','manual')),
  accept_timeout_min          int,
  customer_can_cancel         boolean,
  default_prep_min            int,
  max_orders_per_slot         int,
  slot_min                    int,
  last_order_before_close_min int,
  allow_guest                 boolean,
  require_phone               boolean,
  require_otp                 boolean,
  require_name                boolean,
  require_email               boolean,
  sold_out_display            text CHECK (sold_out_display IN ('hide','show_disabled')),
  allow_item_notes            boolean,
  max_qty_per_item            int,
  receipt_channel             text CHECK (receipt_channel IN ('none','whatsapp','email')),
  receipt_footer              text,
  notify_sound                boolean,
  web_ordering_mode           text CHECK (web_ordering_mode IN ('order','view_only')),
  is_paused                   boolean NOT NULL DEFAULT false,   -- khusus cabang
  paused_until                timestamptz,
  extra                       jsonb NOT NULL DEFAULT '{}',
  version                     int NOT NULL DEFAULT 1,          -- naik tiap perubahan; console cek untuk sinkron
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  updated_by                  uuid REFERENCES memberships(id),
  updated_via                 text CHECK (updated_via IN ('web_admin','console','system'))
);

-- Channel: web ordering + agregator.
CREATE TABLE channels (
  code  text PRIMARY KEY,        -- dine_in, takeaway, delivery, grabfood, gofood, shopeefood
  kind  text NOT NULL CHECK (kind IN ('own','aggregator'))
);

CREATE TABLE store_channels (
  store_id           uuid NOT NULL REFERENCES stores(id),
  channel            text NOT NULL REFERENCES channels(code),
  is_enabled         boolean NOT NULL DEFAULT true,
  payment_timing     text CHECK (payment_timing IN ('pay_per_order','pay_at_counter','open_bill','partner')),
  dine_in_mode       text CHECK (dine_in_mode IN ('table_qr','counter')),
  min_order_amount   bigint NOT NULL DEFAULT 0,
  allow_scheduled    boolean NOT NULL DEFAULT false,
  max_days_ahead     int NOT NULL DEFAULT 0,
  delivery_radius_km numeric(5,2),
  delivery_fee_rule  jsonb,
  PRIMARY KEY (store_id, channel),
  CHECK (payment_timing <> 'open_bill' OR channel = 'dine_in')
);

CREATE TABLE store_hours (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  channel     text REFERENCES channels(code),     -- NULL = semua channel
  day_of_week int  NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),   -- 1 = Senin
  open_time   time NOT NULL,
  close_time  time NOT NULL                       -- boleh < open_time = lewat tengah malam
);

CREATE TABLE store_closures (
  store_id  uuid NOT NULL REFERENCES stores(id),
  closed_on date NOT NULL,
  reason    text,
  PRIMARY KEY (store_id, closed_on)
);

CREATE TABLE dining_tables (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id  uuid NOT NULL REFERENCES stores(id),
  code      text NOT NULL,
  area      text,                          -- 'Indoor', 'Teras'
  capacity  int,
  qr_token  text NOT NULL UNIQUE,          -- diganti kalau QR lama perlu dimatikan
  qr_rotated_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (store_id, code)
);

-- Perangkat pemesanan di cabang: kiosk berdiri (dan nanti tablet meja, layar antrian).
CREATE TABLE ordering_devices (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id               uuid NOT NULL REFERENCES stores(id),
  type                   text NOT NULL CHECK (type IN ('console','kiosk','table_tablet','queue_display','kitchen_display')),
  code                   text NOT NULL,                 -- 'KIOSK-01'
  name                   text NOT NULL,
  status                 text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','disabled')),
  pairing_code           text UNIQUE,                   -- sekali pakai saat pasang perangkat
  device_token_hash      text,                          -- token login perangkat (hash)
  allowed_channels       text[],                        -- NULL = semua channel aktif cabang, mis. {dine_in,takeaway}
  payment_terminal_integration_id uuid,                 -- EDC kartu yang tersambung ke kiosk ini
  payment_terminal_ref   text,                          -- ID terminal EDC di partner
  printer_config         jsonb,                         -- printer struk/nomor antrian
  idle_reset_sec         int NOT NULL DEFAULT 60,       -- kembali ke layar awal kalau tidak dipakai
  require_phone          boolean,                       -- NULL = ikut config cabang
  default_language       text NOT NULL DEFAULT 'id',
  extra                  jsonb NOT NULL DEFAULT '{}',
  last_seen_at           timestamptz,
  app_version            text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, code)
);

-- Printer per cabang (Bluetooth/LAN/USB dari console Android).
CREATE TABLE printers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  name        text NOT NULL,                  -- 'Kasir', 'Dapur', 'Bar'
  role        text NOT NULL CHECK (role IN ('receipt','kitchen','label')),
  connection  text NOT NULL CHECK (connection IN ('bluetooth','lan','usb','sunmi_builtin')),
  address     text,                           -- MAC / IP:port
  paper_width_mm int NOT NULL DEFAULT 58 CHECK (paper_width_mm IN (58,80)),
  device_id   uuid REFERENCES ordering_devices(id),   -- console yang memegang printer ini
  copies      int NOT NULL DEFAULT 1,
  is_active   boolean NOT NULL DEFAULT true
);

-- Item kategori/dish tertentu dicetak ke printer dapur tertentu. Tidak ada rute = printer dapur default.
CREATE TABLE print_routes (
  printer_id  uuid NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
  category_id uuid,
  dish_id     uuid,
  CHECK ((category_id IS NULL) <> (dish_id IS NULL))
);

CREATE TABLE store_queue_counters (
  store_id      uuid NOT NULL REFERENCES stores(id),
  business_date date NOT NULL,
  last_number   int  NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, business_date)
);

-- Shift kasir: buka dengan modal awal, tutup dengan hitung uang laci.
CREATE TABLE cashier_shifts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES stores(id),
  device_id       uuid REFERENCES ordering_devices(id),
  opened_by       uuid NOT NULL REFERENCES memberships(id),
  closed_by       uuid REFERENCES memberships(id),
  opening_cash    bigint NOT NULL DEFAULT 0,
  expected_cash   bigint,                     -- dihitung sistem saat tutup
  counted_cash    bigint,                     -- dihitung kasir
  cash_difference bigint GENERATED ALWAYS AS (counted_cash - expected_cash) STORED,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_at       timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz,
  note            text
);
CREATE UNIQUE INDEX cashier_shifts_one_open ON cashier_shifts (device_id) WHERE status = 'open';

-- Kas masuk/keluar di luar penjualan (beli es batu, setor ke bank).
CREATE TABLE cash_movements (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id   uuid NOT NULL REFERENCES cashier_shifts(id),
  type       text NOT NULL CHECK (type IN ('cash_in','cash_out')),
  amount     bigint NOT NULL CHECK (amount > 0),
  reason     text NOT NULL,
  created_by uuid NOT NULL REFERENCES memberships(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settings_audit_log (
  id           bigserial PRIMARY KEY,
  merchant_id  uuid NOT NULL REFERENCES merchants(id),
  store_id     uuid REFERENCES stores(id),
  table_name   text NOT NULL,
  record_id    text NOT NULL,
  changed_by   uuid REFERENCES memberships(id),
  changed_via  text NOT NULL DEFAULT 'web_admin' CHECK (changed_via IN ('web_admin','console','system')),
  device_id    uuid REFERENCES ordering_devices(id),
  old_value    jsonb,
  new_value    jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);

---------------------------------------------------------------- 2. Menu
CREATE TABLE tax_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  code        text NOT NULL,                       -- 'standard', 'bebas_pajak'
  name        text NOT NULL,
  UNIQUE (merchant_id, code)
);

CREATE TABLE dishes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL REFERENCES merchants(id),
  name            text NOT NULL,
  description     text,
  kind            text NOT NULL DEFAULT 'item' CHECK (kind IN ('item','modifier')),
  sku             text,
  plu             text,
  base_price      bigint NOT NULL DEFAULT 0 CHECK (base_price >= 0),
  tax_category_id uuid REFERENCES tax_categories(id),
  track_stock     boolean NOT NULL DEFAULT false,      -- stok dihitung per cabang
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  UNIQUE (merchant_id, id)
);
CREATE UNIQUE INDEX dishes_sku_uq ON dishes (merchant_id, sku) WHERE sku IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX dishes_plu_uq ON dishes (merchant_id, plu) WHERE plu IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE dish_images (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dish_id    uuid NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  url        text NOT NULL,
  alt        text,
  sort_order int NOT NULL DEFAULT 0,
  is_primary boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX dish_images_one_primary ON dish_images (dish_id) WHERE is_primary;

CREATE TABLE customization_groups (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id    uuid NOT NULL,
  parent_dish_id uuid NOT NULL,
  name           text NOT NULL,
  min_select     int NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select     int NOT NULL DEFAULT 1 CHECK (max_select >= 1),
  sort_order     int NOT NULL DEFAULT 0,
  CHECK (min_select <= max_select),
  FOREIGN KEY (merchant_id, parent_dish_id) REFERENCES dishes(merchant_id, id),
  UNIQUE (merchant_id, id)
);

CREATE TABLE customization_options (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid NOT NULL,
  group_id      uuid NOT NULL,
  child_dish_id uuid NOT NULL,
  price_delta   bigint NOT NULL DEFAULT 0,
  is_default    boolean NOT NULL DEFAULT false,
  max_qty       int NOT NULL DEFAULT 1 CHECK (max_qty >= 1),
  sort_order    int NOT NULL DEFAULT 0,
  UNIQUE (group_id, child_dish_id),
  FOREIGN KEY (merchant_id, group_id) REFERENCES customization_groups(merchant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (merchant_id, child_dish_id) REFERENCES dishes(merchant_id, id)
);

-- Cegah loop dan batasi kedalaman saat option disimpan.
CREATE FUNCTION check_customization_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent uuid;
  max_depth int;
  below int;
  above int;
BEGIN
  SELECT parent_dish_id INTO parent FROM customization_groups WHERE id = NEW.group_id;
  IF parent = NEW.child_dish_id THEN
    RAISE EXCEPTION 'customization loop: dish tidak boleh jadi pilihan dirinya sendiri';
  END IF;
  -- Apakah parent bisa dicapai dari child? Kalau ya, ini loop.
  IF EXISTS (
    WITH RECURSIVE down AS (
      SELECT NEW.child_dish_id AS dish_id
      UNION
      SELECT o.child_dish_id FROM down d
      JOIN customization_groups g ON g.parent_dish_id = d.dish_id
      JOIN customization_options o ON o.group_id = g.id
    ) SELECT 1 FROM down WHERE dish_id = parent
  ) THEN
    RAISE EXCEPTION 'customization loop terdeteksi';
  END IF;
  -- Kedalaman di atas parent + 1 + kedalaman di bawah child <= batas merchant.
  SELECT max_modifier_depth INTO max_depth FROM merchant_settings WHERE merchant_id = NEW.merchant_id;
  max_depth := coalesce(max_depth, 5);
  WITH RECURSIVE up AS (
    SELECT parent AS dish_id, 0 AS lvl
    UNION ALL
    SELECT g.parent_dish_id, u.lvl + 1 FROM up u
    JOIN customization_options o ON o.child_dish_id = u.dish_id
    JOIN customization_groups g ON g.id = o.group_id
    WHERE u.lvl < 20
  ) SELECT max(lvl) INTO above FROM up;
  WITH RECURSIVE down AS (
    SELECT NEW.child_dish_id AS dish_id, 0 AS lvl
    UNION ALL
    SELECT o.child_dish_id, d.lvl + 1 FROM down d
    JOIN customization_groups g ON g.parent_dish_id = d.dish_id
    JOIN customization_options o ON o.group_id = g.id
    WHERE d.lvl < 20
  ) SELECT max(lvl) INTO below FROM down;
  IF above + 1 + below > max_depth THEN
    RAISE EXCEPTION 'customization terlalu dalam: % tingkat, batas %', above + 1 + below, max_depth;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customization_options_cycle BEFORE INSERT OR UPDATE OF child_dish_id, group_id
  ON customization_options FOR EACH ROW EXECUTE FUNCTION check_customization_cycle();

CREATE TABLE categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  name        text NOT NULL,
  sort_order  int NOT NULL DEFAULT 0
);

CREATE TABLE category_dishes (
  category_id uuid NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  dish_id     uuid NOT NULL REFERENCES dishes(id),
  sort_order  int NOT NULL DEFAULT 0,
  PRIMARY KEY (category_id, dish_id)
);

ALTER TABLE print_routes ADD FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE;
ALTER TABLE print_routes ADD FOREIGN KEY (dish_id) REFERENCES dishes(id) ON DELETE CASCADE;

-- Stok barang jadi per cabang (Coca Cola kaleng, roti). Resep/bahan baku belum.
CREATE TABLE store_stock (
  store_id      uuid NOT NULL REFERENCES stores(id),
  dish_id       uuid NOT NULL REFERENCES dishes(id),
  qty_on_hand   numeric(12,3) NOT NULL DEFAULT 0,
  low_stock_at  numeric(12,3),                  -- peringatan stok menipis
  auto_sold_out boolean NOT NULL DEFAULT true,  -- habis otomatis saat stok 0
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, dish_id)
);

CREATE TABLE stock_movements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  dish_id     uuid NOT NULL REFERENCES dishes(id),
  type        text NOT NULL CHECK (type IN ('stock_in','stock_out','sale','sale_void','refund','waste','adjustment','opname')),
  qty         numeric(12,3) NOT NULL,             -- + masuk, - keluar
  unit_cost   bigint,
  reason      text,
  order_item_id uuid,                             -- untuk sale/void/refund
  shift_id    uuid REFERENCES cashier_shifts(id),
  created_by  uuid REFERENCES memberships(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (qty <> 0),
  CHECK (type NOT IN ('stock_in','sale_void','refund') OR qty > 0),
  CHECK (type NOT IN ('stock_out','sale','waste') OR qty < 0)
);
CREATE INDEX stock_movements_store_dish ON stock_movements (store_id, dish_id, created_at DESC);

-- Setiap mutasi langsung memperbarui saldo stok.
CREATE FUNCTION apply_stock_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE new_qty numeric; auto boolean;
BEGIN
  INSERT INTO store_stock AS s (store_id, dish_id, qty_on_hand)
  VALUES (NEW.store_id, NEW.dish_id, NEW.qty)
  ON CONFLICT (store_id, dish_id) DO UPDATE SET qty_on_hand = s.qty_on_hand + NEW.qty, updated_at = now()
  RETURNING qty_on_hand, auto_sold_out INTO new_qty, auto;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movements_apply AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();

-- Menu sarapan, happy hour: kategori/dish hanya tampil di jam tertentu.
CREATE TABLE menu_schedules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid REFERENCES categories(id) ON DELETE CASCADE,
  dish_id     uuid REFERENCES dishes(id) ON DELETE CASCADE,
  store_id    uuid REFERENCES stores(id),               -- NULL = semua cabang
  day_of_week int NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  start_time  time NOT NULL,
  end_time    time NOT NULL,
  CHECK ((category_id IS NULL) <> (dish_id IS NULL))
);

-- Harga dan ketersediaan per cabang per channel. Tidak ada baris = base_price, tersedia.
CREATE TABLE store_dish_prices (
  store_id     uuid NOT NULL REFERENCES stores(id),
  dish_id      uuid NOT NULL REFERENCES dishes(id),
  channel      text NOT NULL REFERENCES channels(code),
  price        bigint CHECK (price >= 0),               -- NULL = base_price
  is_available boolean NOT NULL DEFAULT true,
  PRIMARY KEY (store_id, dish_id, channel)
);

-- Harga tambahan pilihan bisa beda per cabang/channel (ESB "Additional price").
CREATE TABLE option_price_overrides (
  option_id   uuid NOT NULL REFERENCES customization_options(id) ON DELETE CASCADE,
  store_id    uuid REFERENCES stores(id),               -- NULL = semua cabang
  channel     text REFERENCES channels(code),           -- NULL = semua channel
  price_delta bigint NOT NULL
);
CREATE UNIQUE INDEX option_price_overrides_uq ON option_price_overrides
  (option_id, coalesce(store_id, '00000000-0000-0000-0000-000000000000'), coalesce(channel, ''));

---------------------------------------------------------------- 7. Lapisan integrasi
CREATE TABLE integration_providers (
  code          text PRIMARY KEY,                       -- esb, midtrans, xendit, grabfood, gofood, crm_internal
  category      text NOT NULL CHECK (category IN ('pos','payment','aggregator','crm','delivery')),
  name          text NOT NULL,
  capabilities  jsonb NOT NULL DEFAULT '{}',            -- {"max_modifier_depth":1,"open_bill":false}
  config_schema jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE integrations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL REFERENCES merchants(id),
  store_id        uuid REFERENCES stores(id),           -- NULL = semua cabang
  provider_code   text NOT NULL REFERENCES integration_providers(code),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','paused','error')),
  config          jsonb NOT NULL DEFAULT '{}',
  credentials_ref text,                                 -- pointer ke secret manager, bukan secret
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX integrations_uq ON integrations
  (merchant_id, provider_code, coalesce(store_id, '00000000-0000-0000-0000-000000000000'));

ALTER TABLE ordering_devices ADD FOREIGN KEY (payment_terminal_integration_id) REFERENCES integrations(id);

CREATE TABLE external_mappings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  entity_type    text NOT NULL CHECK (entity_type IN
                   ('store','dish','customization_option','customization_group','category',
                    'payment_method','channel','order_status','charge_rule','device')),
  entity_id      text NOT NULL,                         -- uuid, atau kode untuk channel/status
  external_id    text,
  external_code  text,
  send_as        text CHECK (send_as IN ('item','extra','note')),
  extra          jsonb NOT NULL DEFAULT '{}',
  synced_at      timestamptz,
  UNIQUE (integration_id, entity_type, entity_id)
);
CREATE INDEX external_mappings_reverse ON external_mappings (integration_id, entity_type, external_id);

CREATE TABLE payment_methods (
  code         text PRIMARY KEY,                        -- qris, va_bca, gopay, card, cash_at_counter
  type         text NOT NULL CHECK (type IN ('qris','va','ewallet','card','card_present','cash','other')),
  display_name text NOT NULL,
  is_active    boolean NOT NULL DEFAULT true
);

CREATE TABLE merchant_payment_methods (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id             uuid NOT NULL REFERENCES merchants(id),
  payment_method_code     text NOT NULL REFERENCES payment_methods(code),
  integration_id          uuid REFERENCES integrations(id),  -- gateway; NULL untuk cash_at_counter
  fee_percent             numeric(5,2) NOT NULL DEFAULT 0,
  fee_fixed               bigint NOT NULL DEFAULT 0,
  fee_charged_to_customer boolean NOT NULL DEFAULT false,
  is_enabled              boolean NOT NULL DEFAULT true,
  UNIQUE (merchant_id, payment_method_code)
);

CREATE TABLE store_payment_methods (
  store_id                   uuid NOT NULL REFERENCES stores(id),
  merchant_payment_method_id uuid NOT NULL REFERENCES merchant_payment_methods(id),
  is_enabled                 boolean NOT NULL DEFAULT true,
  channels                   text[],                    -- NULL = semua channel
  sources                    text[],                    -- NULL = semua; mis. {kiosk} untuk EDC
  min_amount                 bigint,
  max_amount                 bigint,
  sort_order                 int NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, merchant_payment_method_id)
);

---------------------------------------------------------------- Pajak, biaya, promo
CREATE TABLE charge_rules (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id            uuid NOT NULL REFERENCES merchants(id),
  store_id               uuid REFERENCES stores(id),    -- NULL = semua cabang
  type                   text NOT NULL CHECK (type IN ('tax','service','packaging','delivery','custom')),
  code                   text NOT NULL,                 -- 'pb1', 'service' (override cabang pakai code sama)
  name                   text NOT NULL,
  sequence               int  NOT NULL,
  base                   text NOT NULL CHECK (base IN ('subtotal','after_discount','running_total')),
  rate                   numeric(6,3),
  fixed_amount           bigint,
  is_inclusive           boolean NOT NULL DEFAULT false,
  channels               text[],                        -- NULL = semua channel
  exempt_tax_category_ids uuid[],
  rounding               text NOT NULL DEFAULT 'round' CHECK (rounding IN ('round','floor','ceil')),
  is_active              boolean NOT NULL DEFAULT true,
  CHECK ((rate IS NULL) <> (fixed_amount IS NULL))
);
CREATE UNIQUE INDEX charge_rules_uq ON charge_rules
  (merchant_id, code, coalesce(store_id, '00000000-0000-0000-0000-000000000000'));

CREATE TABLE merchant_rounding (   -- pembulatan total akhir
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  store_id    uuid REFERENCES stores(id),
  mode        text NOT NULL CHECK (mode IN ('none','nearest_100','down_100','up_100'))
);

CREATE TABLE promotions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL REFERENCES merchants(id),
  code               text,
  name               text NOT NULL,
  type               text NOT NULL CHECK (type IN ('percent','amount','free_item')),
  value              bigint NOT NULL,
  max_discount       bigint,
  min_spend          bigint NOT NULL DEFAULT 0,
  channels           text[],
  starts_at          timestamptz NOT NULL,
  ends_at            timestamptz NOT NULL,
  usage_limit        int,
  per_customer_limit int,
  is_active          boolean NOT NULL DEFAULT true,
  CHECK (starts_at < ends_at)
);
CREATE UNIQUE INDEX promotions_code_uq ON promotions (merchant_id, upper(code)) WHERE code IS NOT NULL;

CREATE TABLE promotion_stores (
  promotion_id uuid NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
  store_id     uuid NOT NULL REFERENCES stores(id),
  PRIMARY KEY (promotion_id, store_id)
);

---------------------------------------------------------------- Pelanggan (profil lengkap di CRM)
CREATE TABLE customers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL REFERENCES merchants(id),
  phone           text,
  email           text,
  name            text,
  is_guest        boolean NOT NULL DEFAULT true,
  crm_customer_id text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (phone IS NOT NULL OR email IS NOT NULL)
);
CREATE UNIQUE INDEX customers_phone_uq ON customers (merchant_id, phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX customers_crm_uq   ON customers (merchant_id, crm_customer_id) WHERE crm_customer_id IS NOT NULL;

---------------------------------------------------------------- 3 & 5. Pesanan
CREATE TABLE table_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  table_id    uuid NOT NULL REFERENCES dining_tables(id),
  customer_id uuid REFERENCES customers(id),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','bill_requested','paid','closed','cancelled')),
  guest_count int,
  opened_via  text NOT NULL DEFAULT 'qr' CHECK (opened_via IN ('qr','console')),
  opened_by   uuid REFERENCES memberships(id),
  closed_by   uuid REFERENCES memberships(id),
  moved_from_table_id uuid REFERENCES dining_tables(id),   -- pindah meja
  subtotal    bigint NOT NULL DEFAULT 0,
  discount_total bigint NOT NULL DEFAULT 0,
  charge_total   bigint NOT NULL DEFAULT 0,
  grand_total    bigint NOT NULL DEFAULT 0,
  opened_at   timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz
);
-- Satu meja hanya boleh punya satu bill yang masih terbuka.
CREATE UNIQUE INDEX table_sessions_one_open ON table_sessions (table_id)
  WHERE status IN ('open','bill_requested');

CREATE TABLE orders (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id           uuid NOT NULL REFERENCES merchants(id),
  store_id              uuid NOT NULL,
  customer_id           uuid REFERENCES customers(id),
  source                text NOT NULL DEFAULT 'web' CHECK (source IN ('web','qr_table','kiosk','console','aggregator','pos')),
  device_id             uuid REFERENCES ordering_devices(id),
  source_integration_id uuid REFERENCES integrations(id),
  external_order_id     text,
  channel               text NOT NULL REFERENCES channels(code),
  table_id              uuid REFERENCES dining_tables(id),
  table_session_id      uuid REFERENCES table_sessions(id),
  business_date         date NOT NULL,
  order_no              text NOT NULL,
  queue_number          text,
  scheduled_at          timestamptz,
  delivery_address      jsonb,
  customer_name         text,
  customer_phone        text,
  customer_email        text,
  notes                 text,
  subtotal              bigint NOT NULL DEFAULT 0,
  discount_total        bigint NOT NULL DEFAULT 0,
  charge_total          bigint NOT NULL DEFAULT 0,
  rounding_amount       bigint NOT NULL DEFAULT 0,
  grand_total           bigint NOT NULL DEFAULT 0,
  status                text NOT NULL DEFAULT 'pending_payment' CHECK (status IN
                          ('pending_payment','expired','placed','sent_to_pos','pos_failed',
                           'preparing','ready','completed','cancelled','refunded')),
  payment_status        text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN
                          ('unpaid','pending','paid','on_bill','pay_at_counter','paid_by_partner',
                           'partially_refunded','refunded')),
  idempotency_key       text,
  placed_at             timestamptz NOT NULL DEFAULT now(),
  paid_at               timestamptz,
  completed_at          timestamptz,
  cancelled_at          timestamptz,
  cancel_reason         text,
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id),
  UNIQUE (store_id, business_date, order_no),
  UNIQUE (store_id, idempotency_key),
  UNIQUE (source_integration_id, external_order_id),
  CHECK (source <> 'aggregator' OR (source_integration_id IS NOT NULL AND external_order_id IS NOT NULL)),
  CHECK (payment_status <> 'on_bill' OR table_session_id IS NOT NULL),
  created_by            uuid REFERENCES memberships(id),     -- kasir yang input (console)
  shift_id              uuid REFERENCES cashier_shifts(id),
  guest_count           int,
  CHECK (source NOT IN ('kiosk','console') OR device_id IS NOT NULL),
  CHECK (source <> 'console' OR created_by IS NOT NULL)
);
CREATE INDEX orders_store_status ON orders (store_id, status, placed_at DESC);
CREATE INDEX orders_customer ON orders (customer_id, placed_at DESC);

CREATE TABLE order_items (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id              uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  parent_order_item_id  uuid REFERENCES order_items(id) ON DELETE CASCADE,
  dish_id               uuid NOT NULL REFERENCES dishes(id),
  customization_option_id uuid REFERENCES customization_options(id),   -- NULL untuk item level atas
  depth                 int  NOT NULL DEFAULT 0,
  name_snapshot         text NOT NULL,
  group_name_snapshot   text,
  sku_snapshot          text,
  plu_snapshot          text,
  unit_price            bigint NOT NULL,
  qty                   int NOT NULL CHECK (qty > 0),
  line_total            bigint NOT NULL,
  note                  text,
  sort_order            int NOT NULL DEFAULT 0,
  kitchen_printed_at    timestamptz,
  voided_at             timestamptz,
  voided_by             uuid REFERENCES memberships(id),
  void_reason           text,
  CHECK ((voided_at IS NULL) = (voided_by IS NULL)),
  CHECK ((parent_order_item_id IS NULL) = (depth = 0)),
  CHECK ((parent_order_item_id IS NULL) = (customization_option_id IS NULL))
);
CREATE INDEX order_items_order ON order_items (order_id);

CREATE TABLE order_charges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    uuid REFERENCES orders(id) ON DELETE CASCADE,
  table_session_id uuid REFERENCES table_sessions(id) ON DELETE CASCADE,
  charge_rule_id uuid REFERENCES charge_rules(id),
  type        text NOT NULL,
  name        text NOT NULL,
  sequence    int  NOT NULL,
  base        text NOT NULL,
  rate        numeric(6,3),
  base_amount bigint NOT NULL,
  amount      bigint NOT NULL,
  is_inclusive boolean NOT NULL DEFAULT false,
  CHECK ((order_id IS NULL) <> (table_session_id IS NULL))
);

CREATE TABLE order_discounts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     uuid REFERENCES orders(id) ON DELETE CASCADE,
  table_session_id uuid REFERENCES table_sessions(id) ON DELETE CASCADE,
  promotion_id uuid REFERENCES promotions(id),
  code         text,
  name         text NOT NULL,
  amount       bigint NOT NULL CHECK (amount >= 0),
  applied_by   uuid REFERENCES memberships(id),     -- diskon manual dari kasir
  reason       text,
  CHECK ((order_id IS NULL) <> (table_session_id IS NULL)),
  CHECK (promotion_id IS NOT NULL OR applied_by IS NOT NULL)
);

CREATE TABLE order_status_history (
  id          bigserial PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status text,
  to_status   text NOT NULL,
  actor_type  text NOT NULL CHECK (actor_type IN ('customer','staff','system','pos','partner')),
  actor_id    text,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

---------------------------------------------------------------- Pembayaran & refund
CREATE TABLE payments (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id                   uuid REFERENCES orders(id),
  table_session_id           uuid REFERENCES table_sessions(id),
  integration_id             uuid REFERENCES integrations(id),     -- gateway; NULL = tunai di kasir
  device_id                  uuid REFERENCES ordering_devices(id), -- kiosk/console tempat bayar
  shift_id                   uuid REFERENCES cashier_shifts(id),
  received_by                uuid REFERENCES memberships(id),
  amount_tendered            bigint,                               -- uang diterima (tunai)
  change_amount              bigint GENERATED ALWAYS AS (amount_tendered - amount) STORED,
  reference_no               text,                                 -- no. approval EDC / transfer
  merchant_payment_method_id uuid NOT NULL REFERENCES merchant_payment_methods(id),
  amount                     bigint NOT NULL CHECK (amount > 0),
  fee_amount                 bigint NOT NULL DEFAULT 0,
  status                     text NOT NULL DEFAULT 'pending' CHECK (status IN
                               ('pending','paid','expired','failed','cancelled')),
  provider_ref               text,
  checkout_url               text,
  qr_string                  text,
  idempotency_key            text NOT NULL UNIQUE,
  expires_at                 timestamptz,
  paid_at                    timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  CHECK ((order_id IS NULL) <> (table_session_id IS NULL)),
  CHECK (amount_tendered IS NULL OR amount_tendered >= amount)
);
CREATE UNIQUE INDEX payments_provider_ref_uq ON payments (integration_id, provider_ref) WHERE provider_ref IS NOT NULL;

CREATE TABLE refunds (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      uuid REFERENCES orders(id),
  table_session_id uuid REFERENCES table_sessions(id),
  payment_id    uuid NOT NULL REFERENCES payments(id),
  amount        bigint NOT NULL CHECK (amount > 0),
  reason        text NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
  provider_ref  text,
  requested_by  uuid REFERENCES memberships(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz
);

CREATE TABLE refund_items (
  refund_id     uuid NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  order_item_id uuid NOT NULL REFERENCES order_items(id),
  qty           int NOT NULL CHECK (qty > 0),
  amount        bigint NOT NULL,
  PRIMARY KEY (refund_id, order_item_id)
);

-- Total refund (selain yang gagal) tidak boleh melebihi pembayaran.
CREATE FUNCTION check_refund_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE paid bigint; refunded bigint;
BEGIN
  SELECT amount INTO paid FROM payments WHERE id = NEW.payment_id FOR UPDATE;
  SELECT coalesce(sum(amount),0) INTO refunded FROM refunds
   WHERE payment_id = NEW.payment_id AND status <> 'failed' AND id <> NEW.id;
  IF refunded + NEW.amount > paid THEN
    RAISE EXCEPTION 'refund % melebihi sisa pembayaran %', NEW.amount, paid - refunded;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER refunds_total BEFORE INSERT OR UPDATE OF amount, status ON refunds
  FOR EACH ROW EXECUTE FUNCTION check_refund_total();

---------------------------------------------------------------- Antrean & webhook (semua partner)
CREATE TABLE integration_jobs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL REFERENCES integrations(id),
  entity_type    text NOT NULL,
  entity_id      uuid NOT NULL,
  action         text NOT NULL,           -- push_order, push_menu, set_availability, create_charge, refund
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed','dead')),
  attempts       int NOT NULL DEFAULT 0,
  next_run_at    timestamptz NOT NULL DEFAULT now(),
  external_ref   text,
  request        jsonb,
  response       jsonb,
  last_error     text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX integration_jobs_due ON integration_jobs (next_run_at) WHERE status IN ('queued','failed');

CREATE TABLE webhook_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id    uuid NOT NULL REFERENCES integrations(id),
  external_event_id text NOT NULL,
  event_type        text NOT NULL,
  payload           jsonb NOT NULL,
  signature_valid   boolean NOT NULL,
  received_at       timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz,
  error             text,
  UNIQUE (integration_id, external_event_id)
);

-- Event perilaku untuk CRM; dikosongkan setelah terkirim.
CREATE TABLE event_outbox (
  id          bigserial PRIMARY KEY,
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  payload     jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  attempts    int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Riwayat cetak: struk, tiket dapur, QR meja, cetak ulang.
CREATE TABLE print_jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL REFERENCES stores(id),
  printer_id   uuid NOT NULL REFERENCES printers(id),
  type         text NOT NULL CHECK (type IN ('receipt','kitchen_ticket','bill','table_qr','shift_report','void_ticket')),
  order_id     uuid REFERENCES orders(id),
  table_session_id uuid REFERENCES table_sessions(id),
  table_id     uuid REFERENCES dining_tables(id),
  shift_id     uuid REFERENCES cashier_shifts(id),
  is_reprint   boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','printed','failed')),
  error        text,
  requested_by uuid REFERENCES memberships(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  printed_at   timestamptz
);

---------------------------------------------------------------- Nomor antrian
CREATE FUNCTION next_queue_number(p_store uuid, p_business_date date) RETURNS int
LANGUAGE sql AS $$
  INSERT INTO store_queue_counters AS c (store_id, business_date, last_number)
  VALUES (p_store, p_business_date, 1)
  ON CONFLICT (store_id, business_date) DO UPDATE SET last_number = c.last_number + 1
  RETURNING last_number;
$$;

-- Config efektif cabang = store_settings, kalau NULL ambil merchant_settings.
CREATE VIEW effective_store_settings AS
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
  ms.max_modifier_depth
FROM stores s
JOIN merchant_settings ms ON ms.merchant_id = s.merchant_id
LEFT JOIN store_settings ss ON ss.store_id = s.id;
