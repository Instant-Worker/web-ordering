-- Servana Studio staff: invite links, and starting roles every merchant can edit (ADR-024).

-- An invite is a link the owner shares (WhatsApp, chat, in person). Sending email is a third-party
-- integration, so the platform only makes the link. The link carries a random token; only its SHA-256 is
-- stored. Accepting it creates the membership with the chosen role and stores.
CREATE TABLE staff_invites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid NOT NULL REFERENCES merchants(id),
  email        text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  full_name    text CHECK (full_name IS NULL OR length(full_name) BETWEEN 1 AND 120),
  role_id      uuid NOT NULL,
  -- Null = every store of the merchant, as with membership_stores having no rows.
  store_ids    uuid[] CHECK (store_ids IS NULL OR cardinality(store_ids) > 0),
  token_hash   text NOT NULL UNIQUE,
  invited_by   uuid REFERENCES memberships(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  accepted_by  uuid REFERENCES users(id),
  revoked_at   timestamptz,
  FOREIGN KEY (merchant_id, role_id) REFERENCES roles(merchant_id, id)
);
-- One open invite per email per merchant; a new link replaces the old one.
CREATE UNIQUE INDEX staff_invites_open_email ON staff_invites (merchant_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL;

ALTER TABLE roles ADD COLUMN description text CHECK (description IS NULL OR length(description) <= 200);
ALTER TABLE roles ADD CONSTRAINT roles_name_length CHECK (length(name) BETWEEN 1 AND 40);

-- Starting roles for merchants that have none of these yet. They are ordinary roles: the owner can rename,
-- change or delete them. New merchants get the same set at sign-up (src/server/staff/roles.ts).
WITH added AS (
  INSERT INTO roles (merchant_id, name, description, is_system)
  SELECT m.id, t.name, t.description, false
  FROM merchants m
  CROSS JOIN (VALUES
    ('Manajer toko', 'Mengatur toko, meja, perangkat, shift dan laporan'),
    ('Kasir', 'Menerima pesanan dan pembayaran di Servana Counter'),
    ('Dapur', 'Melihat pesanan dan mengubah status masak')
  ) AS t(name, description)
  WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.merchant_id = m.id AND r.name = t.name)
  RETURNING id, name
)
INSERT INTO role_permissions (role_id, permission_code)
SELECT a.id, p.code
FROM added a
JOIN (VALUES
  ('Manajer toko', 'menu.read'), ('Manajer toko', 'menu.availability'), ('Manajer toko', 'store.read'),
  ('Manajer toko', 'store.write'), ('Manajer toko', 'table.manage'), ('Manajer toko', 'counter.access'),
  ('Manajer toko', 'device.manage'), ('Manajer toko', 'shift.manage'), ('Manajer toko', 'order.create'),
  ('Manajer toko', 'order.cancel'), ('Manajer toko', 'order.void'), ('Manajer toko', 'order.discount'),
  ('Manajer toko', 'order.kitchen'), ('Manajer toko', 'payment.take'), ('Manajer toko', 'report.read'),
  ('Manajer toko', 'report.close_day'), ('Manajer toko', 'stock.manage'),
  ('Kasir', 'menu.read'), ('Kasir', 'menu.availability'), ('Kasir', 'counter.access'), ('Kasir', 'order.create'),
  ('Kasir', 'order.cancel'), ('Kasir', 'payment.take'), ('Kasir', 'table.manage'), ('Kasir', 'shift.manage'),
  ('Dapur', 'menu.read'), ('Dapur', 'menu.availability'), ('Dapur', 'counter.access'), ('Dapur', 'order.kitchen')
) AS t(role_name, code) ON t.role_name = a.name
JOIN permissions p ON p.code = t.code;
