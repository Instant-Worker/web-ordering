-- Batas menit layar dapur (KDS, FASE3-01) per cabang: pesanan diberi tanda HAMPIR sesudah kds_warn_min menit
-- dan TERLAMBAT sesudah kds_late_min menit sejak masuk dapur. NULL di keduanya = bawaan aplikasi (8 dan 15,
-- ASUMSI yang belum diuji di dapur sungguhan). Tambahan saja: versi aplikasi sebelumnya tidak membaca kolom ini.

ALTER TABLE store_settings
  ADD COLUMN kds_warn_min smallint CONSTRAINT store_settings_kds_warn_min_range CHECK (kds_warn_min BETWEEN 1 AND 240),
  ADD COLUMN kds_late_min smallint CONSTRAINT store_settings_kds_late_min_range CHECK (kds_late_min BETWEEN 1 AND 240),
  ADD CONSTRAINT store_settings_kds_pair CHECK ((kds_warn_min IS NULL) = (kds_late_min IS NULL) AND (kds_warn_min IS NULL OR kds_warn_min < kds_late_min));
