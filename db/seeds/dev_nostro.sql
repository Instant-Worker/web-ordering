-- Development fixture only. Never run against production.
-- Store names follow the current preview config; replace with Nostro's approved data.

INSERT INTO merchants (id, name, slug) VALUES
  ('4e0d0000-0000-4000-8000-000000000001', 'Nostro Cafe', 'nostro-cafe')
ON CONFLICT (id) DO NOTHING;

INSERT INTO merchant_settings (merchant_id) VALUES
  ('4e0d0000-0000-4000-8000-000000000001')
ON CONFLICT (merchant_id) DO NOTHING;

INSERT INTO stores (id, merchant_id, code, name) VALUES
  ('4e0d0000-0000-4000-8000-000000000101', '4e0d0000-0000-4000-8000-000000000001', 'TBT', 'Nostro Cafe Tebet')
ON CONFLICT (id) DO NOTHING;

INSERT INTO store_channels (store_id, channel, payment_timing, dine_in_mode) VALUES
  ('4e0d0000-0000-4000-8000-000000000101', 'dine_in', 'pay_per_order', 'table_qr'),
  ('4e0d0000-0000-4000-8000-000000000101', 'takeaway', 'pay_per_order', NULL)
ON CONFLICT (store_id, channel) DO NOTHING;

INSERT INTO roles (id, merchant_id, name, is_system) VALUES
  ('4e0d0000-0000-4000-8000-000000000201', '4e0d0000-0000-4000-8000-000000000001', 'Owner', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_code)
SELECT '4e0d0000-0000-4000-8000-000000000201', code FROM permissions
ON CONFLICT DO NOTHING;
