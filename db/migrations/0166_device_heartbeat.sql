-- Detak perangkat Servana Kasir (KSR-04, ADR-110): tiap 30 detik perangkat melapor bahwa ia hidup dan
-- bagaimana keadaan printernya. Perangkat dianggap terhubung bila detak terakhir kurang dari 90 detik.
-- heartbeat_at = jam server saat laporan diterima; heartbeat_sent_at = jam perangkat, supaya laporan
-- yang datang terlambat (kirim ulang) tidak menimpa laporan yang lebih baru.
-- printer_status = daftar {name, state, detail}; state: ok, offline, paper_out, error, unknown.
-- Tambahan saja, tanpa drop: versi aplikasi sebelumnya tidak membaca kolom ini.

ALTER TABLE ordering_devices
  ADD COLUMN heartbeat_at timestamptz,
  ADD COLUMN heartbeat_sent_at timestamptz,
  ADD COLUMN printer_status jsonb CONSTRAINT ordering_devices_printer_status_array CHECK (jsonb_typeof(printer_status) = 'array');
