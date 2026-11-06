-- ORD2-15b: jenis gambar contoh per kategori. Dish tanpa foto menampilkan gambar contoh menurut jenis kategorinya;
-- bawaan 'umum', tanpa menebak dari nama kategori. Nilai = nama berkas desain (dish-<jenis>.svg).
ALTER TABLE categories
  ADD COLUMN art_kind text NOT NULL DEFAULT 'umum'
  CONSTRAINT categories_art_kind_check CHECK (art_kind IN ('umum', 'makanan', 'minuman_panas', 'minuman_dingin', 'pastry', 'paket'));
