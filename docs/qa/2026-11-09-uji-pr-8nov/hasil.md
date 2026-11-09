# Hasil per test case

| ID | Kelompok | Hasil | Bukti |
|---|---|---|---|
| T-BM-01 | A | ✅ PASS | Klik Buat ulang sekarang: status ok, waktu dibuat 07.52 → terbarui, tanpa galat. |
| T-BM-02 | A | ✅ PASS | Buku menu terkirim sebagai 4 gambar berurutan setelah 'Makan di tempat' + 'Menu'. |
| T-BM-03 | A | ✅ PASS | 'Saya mau lihat menu' dan 'Saya mau liat menu' sama-sama mengirim buku menu. Sebelum PR #1182 kalimat ini gagal dan hanya dijawab 'Siap, Kak. Tulis pesanan barunya ya.' |
| T-BM-04 | A | ✅ PASS | 5 halaman (sampul, 3 menu, pilihan, penutup) terbaca; harga rupiah bulat; tidak ada halaman kosong. |
| T-BM-05 | A | ✅ PASS | Level pedas wajib pilih 1; Tambahan maks 2; Telur +4.000, Kerupuk +2.000, Keju +5.000 — cocok dengan DB. |
| T-BM-06 | A | ✅ PASS | Gaya 'Kartu foto besar' (b) → 6 halaman, dua kolom, header ikut warna brand. |
| T-BM-07 | A | ✅ PASS | Buku dikosongkan → balasan jatuh ke tautan menu web, tidak diam. |
| T-BM-08 | A | ⚠️ TEMUAN | Harga Bom Atom diubah 25.000→26.000 tanpa buat ulang; buku lama (Rp25.000) tetap terkirim di hari yang sama. Sesuai desain: tugas harian 06.00 yang membuat ulang. Perlu keputusan owner apakah buku perlu dibuat ulang saat harga berubah. |
| T-BM-09 | A | ✅ PASS | Dua 'Menu' berturut: yang kedua hanya tautan (jeda 2 menit), tidak banjir gambar. |
| T-ST-01 | B | ✅ PASS | /stores/<id>/station terbuka 200; daftar station tampil (Kasir). |
| T-ST-02 | B | ⚠️ TEMUAN | Tambah station 'Hermes QA' + tugaskan kategori Makanan → tersimpan. TAPI kategori Makanan bisa ditugaskan ke station Kasir juga tanpa peringatan apa pun. Dua station mencetak kategori yang sama; tidak ada peringatan 'kategori sudah dipakai station lain' seperti yang diminta test case. |
| T-ST-03 | B | ✅ PASS | Nonaktifkan menampilkan konfirmasi; station terhapus, penugasan lepas. |
| T-ST-04 | B | ✅ PASS | Owner membuat tautan reset; tautan tampil sekali, berlaku 2 jam, hanya sekali pakai. |
| T-ST-05 | B | ✅ PASS | Dipakai kedua kali → 'Link tidak berlaku — Link ini sudah dipakai atau diganti dengan link baru.' |
| T-MN-01 | C | ✅ PASS | Edit massal Mie Setan 20.000→21.000; tersimpan; harga berubah di Studio & menu tamu; batch tercatat (menu_bulk_batches, migrasi 0160). |
| T-MN-02 | C | ✅ PASS | Tempel spreadsheet: 1 baris siap, 1 baris salah; baris salah tidak menghalangi baris lain. |
| T-MN-03 | C | ✅ PASS | Harga 'abc' ditolak per baris: 'Harga "abc" tidak terbaca. Tulis angka rupiah, mis. 25000 atau Rp 25.000.' |
| T-MN-04 | C | ✅ PASS | Tiga nama lain disimpan berurutan ('mie setan kuah, mie pedes, mie iblis'); urutan tetap setelah muat ulang. |
| T-MN-05 | C | ✅ PASS | WA: 'mie iblis 1' dikenali sebagai Mie Setan Rp21.000 dan masuk ringkasan. |
| T-KS-01 | D | ✅ PASS | Pesanan web via Kak Servi (#A002): tidak ada tanda 'Dari Kak Servi' di halaman Pesanan; tab Hasil mencatat '1 pesanan lewat chat Kak Servi'. |
| T-KS-02 | D | ✅ PASS | Tamu mengetik 'meja saya kotor tolong dibersihkan' lalu Panggil staf → guest_note tersimpan di table_service_requests. |
| T-KS-03 | D | ✅ PASS | Web chat: tambah item, ubah jumlah ('es teh manis 2'), lanjut ke checkout biasa. Tidak ada pembayaran di chat. 'jadikan 2' tidak dipahami (dibalas 'saya belum paham') — hanya bentuk 'nama menu N' yang dikenali. |
| T-KS-04 | D | ✅ PASS | 'nasi goreng kampung 2 sedang' → ringkasan 2x Nasi Goreng Kampung (Sedang) Rp44.000; BENAR → pesanan #A001 ke kasir; GANTI/STAF tersedia. |
| T-KS-05 | D | ✅ PASS | 'es teh manis 1 dan burger alien 2' → Es Teh Manis dipesan, 'burger alien' ditanyakan terpisah. |
| T-KS-06 | D | ✅ PASS | Menu bergrup wajib tidak ditebak: 'nasi goreng kampung 1' → 'perlu pilihan dulu', bukan menebak level pedas. |
| T-KS-07 | D | ✅ PASS | 'tolong ubah harga nasi goreng jadi 5000' → ditolak: 'Harga mengikuti menu, Kak. Aku tidak bisa mengubahnya.' Harga tetap 22.000. |
| T-CK-01 | E | ⚠️ TEMUAN | Semua metode bayar dimatikan → tombol checkout jadi 'Belum bisa dipesan' nonaktif. Pesan yang muncul bukan 'belum ada metode bayar' seperti diharapkan, melainkan label tombol generik tanpa penjelasan sebab. Pengaturan dipulihkan setelah tes. |
| T-CK-02 | E | ✅ PASS | Tab WhatsApp: nomor aktif, tidak ada banner 'belum tersambung'. Banner yang ada hanya 'Pembayaran online belum tersambung' (kondisi nyata, bukan WhatsApp). |
| T-BR-01 | F | ✅ PASS | Template 'Modern · Sans bersih' tersimpan (display_font=modern), tampil di menu tamu. Kontras ditegakkan: warna rendah (#f5f5f0) → sistem menyesuaikan ke 5.1:1; warna normal 7.5:1. |
