-- Ajakan ulasan Google Maps, langkah 1 (#406, ADR-094). Tanpa Google API: setelah tamu menilai pesanan,
-- CRM mengantre satu pesan WhatsApp berisi link ulasan cabang lewat antrean pesan yang sudah ada.
-- Additive saja: versi aplikasi sebelumnya mengabaikan ketiga tabel ini.

-- Saklar dan "Ajak siapa" per merchant. Mati bawaan; bawaan audiens hanya nilai 4-5 (keputusan owner
-- belum final, ADR-094). Tidak ada baris = mati.
CREATE TABLE crm_review_settings (
  merchant_id uuid        PRIMARY KEY REFERENCES merchants(id),
  is_enabled  boolean     NOT NULL DEFAULT false,
  audience    text        NOT NULL DEFAULT 'satisfied' CHECK (audience IN ('satisfied', 'all')),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Link ulasan Google per cabang. Alamat sudah diperiksa di server (hanya https dan hanya alamat Google).
CREATE TABLE crm_review_links (
  merchant_id uuid        NOT NULL,
  store_id    uuid        NOT NULL,
  url         text        NOT NULL CHECK (length(url) <= 500),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, store_id),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id)
);

-- Satu baris per pesanan yang dinilai: apa yang diputuskan CRM tentang ajakannya. Pesan WA-nya ada di
-- crm_messages (message_id); alasan tidak dikirim yang bukan dari pesan ada di `reason`.
CREATE TABLE crm_review_invites (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid        NOT NULL,
  store_id    uuid        NOT NULL,
  order_id    uuid        NOT NULL,
  feedback_id uuid        NOT NULL,
  rating      int         NOT NULL CHECK (rating BETWEEN 1 AND 5),
  customer_id uuid,
  state       text        NOT NULL CHECK (state IN ('pending', 'queued', 'skipped')),
  reason      text,
  message_id  uuid        REFERENCES crm_messages (id),
  due_at      timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz,
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers (merchant_id, id),
  -- Satu ajakan per pesanan, juga bila penilaian dikirim dua kali atau tulisnya diulang.
  UNIQUE (merchant_id, order_id),
  CHECK (expires_at > due_at),
  CHECK ((state = 'skipped') = (reason IS NOT NULL))
);
-- Yang menunggu giliran dinilai ulang oleh jam CRM.
CREATE INDEX crm_review_invites_due ON crm_review_invites (due_at) WHERE state = 'pending';
-- Batas satu ajakan per tamu per cabang per 90 hari.
CREATE INDEX crm_review_invites_guest ON crm_review_invites (merchant_id, store_id, customer_id, created_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX crm_review_invites_listing ON crm_review_invites (merchant_id, created_at DESC);
