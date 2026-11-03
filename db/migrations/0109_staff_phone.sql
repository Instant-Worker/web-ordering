-- Staff phone number for anomaly detection (#612).
-- Optional: boleh kosong, dan mengosongkannya menghapus nomornya.
-- Disimpan ternormalisasi (+62…), seperti nomor lain di Servana.

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS phone text;

-- Validasi format nomor Indonesia di tingkat aplikasi, bukan di database (normalizePhone di lib/contact.ts).
-- NULL = tidak diisi; string kosong tidak disimpan (dibersihkan ke NULL oleh aplikasi).
