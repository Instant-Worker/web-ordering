-- Rekonsiliasi QRIS Midtrans, bagian (a): tingkat 1, pesanan ke notifikasi Midtrans yang sudah tersimpan (ADR-089).
-- Hanya membaca orders/payments/refunds/webhook_events; tabel di bawah menyimpan hasil turunan dan catatan staf.
-- Tabel unggahan dan baris settlement menyusul di bagian (b).

INSERT INTO permissions (code, module, description) VALUES
  ('recon.read', 'report', 'Lihat rekonsiliasi pembayaran'),
  ('recon.upload', 'report', 'Unggah laporan Midtrans dan tandai selisih rekonsiliasi sudah dijelaskan');

-- Fitur baru: hanya Owner yang punya secara bawaan. Peran lain, termasuk Manajer toko, tidak diubah (D9).
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, c.code FROM roles r CROSS JOIN (VALUES ('recon.read'), ('recon.upload')) AS c(code)
WHERE r.is_system AND r.name = 'Owner'
ON CONFLICT DO NOTHING;

-- Hasil pencocokan. Turunan: dihitung ulang dari data sumber, satu baris per (merchant, tingkat, pembayaran).
-- `level` dan `status` sengaja tanpa CHECK yang menutup tingkat 3 (bank) dan sumber lain; jumlah semuanya bigint rupiah.
CREATE TABLE recon_matches (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id      uuid NOT NULL REFERENCES merchants(id),
  store_id         uuid NOT NULL,
  level            smallint NOT NULL CHECK (level >= 1),
  payment_id       uuid REFERENCES payments(id) ON DELETE CASCADE,
  order_id         uuid REFERENCES orders(id) ON DELETE CASCADE,
  business_date    date NOT NULL,
  status           text NOT NULL CHECK (status IN
                     ('cocok','selisih_jumlah','perlu_dicek','belum_dicairkan','tidak_dikenal','refund_chargeback','dikecualikan','menunggu')),
  reason_code      text NOT NULL,
  expected_amount  bigint NOT NULL,
  -- NULL = tidak ada angka dari sumber, bukan nol
  actual_amount    bigint,
  diff_amount      bigint NOT NULL DEFAULT 0,
  computed_version integer NOT NULL DEFAULT 1,
  matched_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id),
  UNIQUE (merchant_id, level, payment_id)
);
CREATE INDEX recon_matches_range ON recon_matches (merchant_id, level, business_date);

-- Tandai sudah dijelaskan (R-REK-06): hanya menyembunyikan dari "perlu perhatian", tidak mengubah status atau angka.
-- Satu baris per aksi (tandai atau batalkan), jadi riwayat siapa dan kapan utuh; keadaan kini = baris terbaru per match_key.
CREATE TABLE recon_resolutions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  match_key   text NOT NULL CHECK (length(match_key) BETWEEN 1 AND 100),
  action      text NOT NULL CHECK (action IN ('explained','undone')),
  note        text CHECK (note IS NULL OR length(note) <= 300),
  acted_by    uuid NOT NULL REFERENCES memberships(id),
  acted_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX recon_resolutions_key ON recon_resolutions (merchant_id, match_key, acted_at DESC);

-- Pengaturan per merchant (R-REK-02, R-REK-08): batas terlambat bukan konstanta di kode. Bagian (a) hanya menyiapkan
-- tabelnya; baris dibuat saat merchant membuka pengaturan di bagian (b), jadi tidak ada merchant lama yang berubah.
CREATE TABLE recon_settings (
  merchant_id       uuid PRIMARY KEY REFERENCES merchants(id),
  late_days_default integer NOT NULL DEFAULT 3 CHECK (late_days_default BETWEEN 0 AND 60),
  alert_amount      bigint  NOT NULL DEFAULT 50000 CHECK (alert_amount >= 0),
  alert_days        integer NOT NULL DEFAULT 5 CHECK (alert_days BETWEEN 0 AND 60),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE recon_late_rules (
  merchant_id   uuid NOT NULL REFERENCES merchants(id),
  payment_group text NOT NULL CHECK (payment_group IN ('qris','ewallet','va','card')),
  late_days     integer NOT NULL CHECK (late_days BETWEEN 0 AND 60),
  PRIMARY KEY (merchant_id, payment_group)
);
