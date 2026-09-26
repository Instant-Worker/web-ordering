-- System reference data. Merchants cannot edit these rows; they choose from them.

INSERT INTO channels (code, kind) VALUES
  ('dine_in', 'own'),
  ('takeaway', 'own'),
  ('delivery', 'own'),
  ('grabfood', 'aggregator'),
  ('gofood', 'aggregator'),
  ('shopeefood', 'aggregator');

-- Launch rails follow docs/INTEGRATIONS.md. Cards stay inactive until a merchant approves them.
INSERT INTO payment_methods (code, type, display_name, is_active) VALUES
  ('qris', 'qris', 'QRIS', true),
  ('gopay', 'ewallet', 'GoPay', true),
  ('shopeepay', 'ewallet', 'ShopeePay', true),
  ('dana', 'ewallet', 'DANA', true),
  ('ovo', 'ewallet', 'OVO', true),
  ('va_bca', 'va', 'BCA Virtual Account', true),
  ('va_bni', 'va', 'BNI Virtual Account', true),
  ('va_bri', 'va', 'BRI Virtual Account', true),
  ('va_mandiri', 'va', 'Mandiri Bill Payment', true),
  ('va_permata', 'va', 'Permata Virtual Account', true),
  ('card', 'card', 'Kartu kredit/debit', false),
  ('cash_at_counter', 'cash', 'Bayar di kasir', true);

-- Capabilities are placeholders until each provider's contract is confirmed.
INSERT INTO integration_providers (code, category, name, capabilities) VALUES
  ('esb', 'pos', 'ESB POS', '{"max_modifier_depth": 1}'),
  ('midtrans', 'payment', 'Midtrans Snap', '{}'),
  ('xendit', 'payment', 'Xendit', '{}');

-- Permissions used by the web admin. Roles are per merchant and pick from this list.
INSERT INTO permissions (code, module, description) VALUES
  ('menu.read', 'menu', 'Lihat menu, kategori dan kustomisasi'),
  ('menu.write', 'menu', 'Ubah menu, kategori dan kustomisasi'),
  ('menu.price', 'menu', 'Ubah harga dasar dan harga per toko'),
  ('menu.availability', 'menu', 'Ubah ketersediaan dan stok item'),
  ('store.read', 'store', 'Lihat konfigurasi toko'),
  ('store.write', 'store', 'Ubah konfigurasi toko, jam buka dan meja'),
  ('payment.config', 'payment', 'Atur metode pembayaran'),
  ('charge.config', 'charge', 'Atur pajak dan biaya layanan'),
  ('staff.manage', 'staff', 'Undang staf dan atur role'),
  ('integration.manage', 'integration', 'Atur koneksi POS dan payment gateway');
