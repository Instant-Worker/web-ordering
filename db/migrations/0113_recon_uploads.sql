-- Rekonsiliasi QRIS Midtrans, bagian (b): unggah laporan transaksi dan payout report (ADR-089).
-- Berkas mentah tidak disimpan: hanya sidik berkas, baris yang sudah dinormalisasi, dan pemetaan kolom yang dipakai.
-- `source` bebas diperluas (sekarang `midtrans`); jumlah semuanya bigint rupiah, NULL = laporan tidak memuatnya (bukan 0).

CREATE TABLE recon_uploads (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id    uuid NOT NULL REFERENCES merchants(id),
  source         text NOT NULL CHECK (length(source) BETWEEN 1 AND 40),
  report_kind    text NOT NULL CHECK (report_kind IN ('transaction_report','payout_report')),
  file_sha256    text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size      integer NOT NULL CHECK (byte_size > 0),
  row_count      integer NOT NULL CHECK (row_count >= 0),
  ok_count       integer NOT NULL DEFAULT 0 CHECK (ok_count >= 0),
  -- baris yang isinya sudah ada dari berkas lain (periode tumpang tindih) atau dobel persis di berkas ini
  duplicate_count integer NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
  error_count    integer NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  -- paling banyak 200 contoh {row, reason}; alasan tidak memuat isi sel
  errors         jsonb NOT NULL DEFAULT '[]'::jsonb,
  column_map     jsonb NOT NULL,
  uploaded_by    uuid NOT NULL REFERENCES memberships(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- unggah ulang berkas yang sama mengembalikan unggahan lama
  UNIQUE (merchant_id, source, report_kind, file_sha256),
  UNIQUE (merchant_id, id)
);

CREATE TABLE recon_settlement_lines (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id             uuid NOT NULL REFERENCES merchants(id),
  upload_id               uuid NOT NULL,
  source                  text NOT NULL,
  report_kind             text NOT NULL CHECK (report_kind IN ('transaction_report','payout_report')),
  row_no                  integer NOT NULL CHECK (row_no >= 1),
  -- sha256 dari bidang yang dinormalisasi, tanpa nomor baris: berkas tumpang tindih tidak menggandakan
  row_hash                text NOT NULL CHECK (row_hash ~ '^[0-9a-f]{64}$'),
  provider_order_id       text CHECK (provider_order_id IS NULL OR length(provider_order_id) BETWEEN 1 AND 200),
  provider_transaction_id text CHECK (provider_transaction_id IS NULL OR length(provider_transaction_id) BETWEEN 1 AND 200),
  payment_type            text CHECK (payment_type IS NULL OR length(payment_type) <= 60),
  gross_amount            bigint NOT NULL,
  fee_amount              bigint,
  net_amount              bigint,
  settled_on              date,
  status_raw              text CHECK (status_raw IS NULL OR length(status_raw) <= 60),
  created_at              timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, upload_id) REFERENCES recon_uploads (merchant_id, id) ON DELETE CASCADE,
  UNIQUE (merchant_id, row_hash),
  -- tanpa kunci tidak ada tebakan dari jumlah saja
  CHECK (provider_order_id IS NOT NULL OR provider_transaction_id IS NOT NULL)
);
CREATE INDEX recon_lines_order ON recon_settlement_lines (merchant_id, provider_order_id);
CREATE INDEX recon_lines_tx ON recon_settlement_lines (merchant_id, provider_transaction_id);

-- Pemetaan kolom terakhir yang dipakai, dipakai lagi pada unggahan berikutnya. Nama kolom tidak ada di kode.
CREATE TABLE recon_column_maps (
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  source      text NOT NULL,
  report_kind text NOT NULL CHECK (report_kind IN ('transaction_report','payout_report')),
  map         jsonb NOT NULL,
  updated_by  uuid NOT NULL REFERENCES memberships(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, source, report_kind)
);
