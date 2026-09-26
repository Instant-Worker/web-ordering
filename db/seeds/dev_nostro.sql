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

-- Guest page colours, kept from the Servana Order preview.
UPDATE merchant_settings
SET extra = extra || '{"theme": {"primary": "#b44e2b", "primaryStrong": "#71301f", "accent": "#d89245", "canvas": "#e9e4de", "surface": "#fffdf8", "ink": "#211c18", "mutedInk": "#6b625a"}}'::jsonb
WHERE merchant_id = '4e0d0000-0000-4000-8000-000000000001' AND NOT extra ? 'theme';

-- Payment methods shown at checkout. No gateway is connected yet; checkout still runs the demo payment.
INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) VALUES
  ('4e0d0000-0000-4000-8000-000000000001', 'qris'),
  ('4e0d0000-0000-4000-8000-000000000001', 'gopay'),
  ('4e0d0000-0000-4000-8000-000000000001', 'va_bca')
ON CONFLICT (merchant_id, payment_method_code) DO NOTHING;

-- Two tables with fixed QR tokens, so /order/nostro-cafe?t=dev-table-1 works on every machine.
INSERT INTO dining_tables (store_id, code, area, qr_token) VALUES
  ('4e0d0000-0000-4000-8000-000000000101', '1', 'Indoor', 'dev-table-1'),
  ('4e0d0000-0000-4000-8000-000000000101', '2', 'Indoor', 'dev-table-2')
ON CONFLICT (qr_token) DO NOTHING;
