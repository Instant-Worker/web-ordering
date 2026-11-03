# Rekonsiliasi QRIS dan bank, Fase 2 item 1 (#742)

Dasar: spek PM ordering `servana-fase2/02-rekonsiliasi-pembayaran.md` (R-REK-01 sampai R-REK-10, tujuh kriteria terima, pecahan bagian a sampai d). Rencana ini tidak menulis ulang spek; ia menambahkan apa yang dibutuhkan engineering. ADR yang dicadangkan: **ADR-087**. Ini rencana teknis, belum ada kode.

## Problem

Owner belum bisa melihat apakah setiap rupiah QRIS dan transfer dari penjualan sudah masuk rekening, kapan, dan berapa potongannya (ROADMAP bagian 7, A12; PRD A12 dan A13 baris 2). Hasil yang dilihat: di Studio › Uang tab "Rekonsiliasi" berisi hitungan cocok dan belum cocok, daftar yang perlu ditindaklanjuti, dan satu baris di ringkasan harian WhatsApp saat ada settlement yang belum cocok. Rekonsiliasi hanya membaca: tidak mengubah pesanan, pembayaran, atau Laporan.

## Ruang lingkup

Masuk: pembayaran Midtrans (QRIS, e-wallet, virtual account) dan mutasi masuk di rekening merchant. Tiga tingkat seperti spek: pesanan ke transaksi Midtrans, transaksi ke settlement Midtrans, settlement ke mutasi bank.

Tidak dicakup: tunai dan EDC, settlement ojol (menyusul lewat unggah file), refund otomatis (ADR-074 sudah ada), API bank, API laporan settlement Midtrans (tidak ada di dokumentasi publik; unggah CSV adalah satu-satunya jalur, thread INTEGRASI 3 Nov 2026), perubahan status pesanan atau pembayaran, impor ke akuntansi, pencocokan banyak settlement ke satu mutasi gabungan (lihat pertanyaan terbuka).

## Research (data yang sudah ada)

- **Notifikasi Midtrans tersimpan.** `webhook_events` (`db/migrations/0001_initial_schema.sql:884`): `integration_id`, `external_event_id`, `payload jsonb` yang sudah diredaksi `redactMidtransPayload` (`src/server/payments/midtrans/notification.ts`), `signature_valid`, `processed_at`, `error`. Karena seluruh badan disimpan kecuali kunci rahasia, bidang seperti `transaction_time`, `settlement_time`, `payment_type`, `gross_amount` ada di `payload`. ASUMSI: bidang itu hadir di setiap notifikasi (dokumentasi publik Midtrans); `parseMidtransNotification` hanya membaca enam bidang, jadi bidang lain tidak divalidasi saat ini.
- **Tabel `payments`** (`0001_initial_schema.sql:801`): `amount bigint` (rupiah bulat), `fee_amount bigint NOT NULL DEFAULT 0`, `status`, `provider_ref` (id transaksi Midtrans, unik per `integration_id`), `idempotency_key` (id pembayaran = `order_id` Midtrans, ADR-034), `paid_at`, `integration_id`. Tidak ada `merchant_id` langsung: lingkup merchant lewat `orders` atau `integrations`. Satu-satunya pemakai `fee_amount` hari ini adalah penutupan hari Counter (`src/server/counter/day-close.ts:141`), dan tidak ada kode yang mengisinya dari Midtrans. Jadi `fee_amount = 0` tidak berarti "tanpa biaya" (R-REK-10): rekonsiliasi tidak boleh membaca kolom itu sebagai MDR.
- **Refund** punya tabel sendiri (`refunds`, `payment_id`, `status`, `provider_ref`); dipakai untuk status "refund atau chargeback".
- **Pesanan uji**: `orders.is_test` (migrasi 0048, ADR-058). `ordersWhere` (`src/server/reports/scope.ts:34`) sudah membuang pesanan uji untuk semua laporan; tingkat 1 memakai aturan yang sama.
- **Ringkasan harian (#153, ADR-054)**: enam baris tetap, urutan tetap, dipangkas ke 1.024 karakter (`src/lib/owner-summary/content.ts`), fakta dari `src/server/owner-summary/facts.ts`, hanya untuk staf dengan `report.read` di semua toko, dikirim lewat OpenWA (ADR-073). Baris ketujuh bersyarat belum ada; "Saran" dipilih dengan urutan prioritas tetap.
- **Nav Studio**: grup "Uang" di `src/lib/studio/nav.ts:118` (Laporan, Laba rugi, Biaya operasional, Shift kasir, Pembayaran, Pajak & biaya). Izin `report.read` memuat grup laporan; `payment.config` untuk Pembayaran; `integration.manage` untuk kunci Midtrans.
- **Sumber laporan Midtrans (temuan INTEGRASI, `servana-integrasi/02-rekonsiliasi-midtrans.md`, dari dokumentasi publik).** Dua laporan diunduh dari dashboard (MAP), bukan lewat API: (1) laporan transaksi (Transactions, ekspor CSV atau Excel, kolom dipilih pengguna, saring per tanggal settlement lewat "more filter", maksimal 30 hari per unduhan, hanya data 1 bulan terakhir); (2) payout report (Billings, Transfer History; memuat MDR dan biaya transaksi per transaksi; dikirim ke email login sebagai 7zip berpassword, Excel kedaluwarsa 3 jam). Nama kolom persis dan jadwal settlement per metode **belum terbukti** (ASUMSI). Berkas contoh asli (laporan transaksi, payout report, mutasi bank) sedang diminta ke owner dan akan ditaruh di `servana-integrasi/contoh/`; pemetaan bawaan ditulis dari berkas itu, bukan dari asumsi. Implikasi: staf harus mengekstrak 7zip lebih dulu (unggahan hanya `.csv`, petunjuknya ditulis di layar), unduhan 30 hari berarti unggahan berulang yang tumpang tindih (idempotensi per baris wajib), dan Midtrans mentransfer total per periode, jadi mutasi bank dicocokkan lewat jumlah bersih dan tanggal, bukan order id.
- **Belum ada**: kode impor CSV, tabel hasil rekonsiliasi, format laporan settlement Midtrans atau mutasi bank. Format-format itu **tidak diketahui** dan ditandai ASUMSI di bawah.

## Principles that apply

`data-security.md` (query berlingkup merchant, data bank pribadi, redaksi, retensi), `testing.md` (uji PostgreSQL nyata, guard diuji dengan merusaknya), `code.md`, `frontend.md` (tabel `th scope`, kata membawa makna, ikon dekoratif), `process.md` (jalur berisiko: uang dan migrasi, rencana wajib, PR di bawah ukuran). CLAUDE.md: rupiah integer, validasi di setiap batas, simpan peristiwa mentah dengan redaksi, idempotensi, tidak ada ketergantungan UI ke SDK Midtrans (format laporan settlement dibaca di `src/server/payments/midtrans/`, pencocokan netral).

## Model data usulan

Nomor migrasi: main sudah di **0107** (`0107_membership_phone.sql`); PR terbuka mengambil 0107 (dua PR: #736, #741), 0108 sampai 0110 (#740). Rencana ini tidak mengambil nomor: PR kode memilih nomor bebas pertama mulai 0108 setelah memverifikasi `origin/main` dan PR terbuka (kemungkinan 0111 atau lebih). Catatan untuk pemilik #736: migrasinya masih 0107 dan bentrok dengan main. ADR-086 dipakai #736, ADR-087 dicadangkan untuk ini. Migrasi tidak pernah mengubah migrasi terapan; selesai migrasi jalankan `npm run db:types`.

Semua tabel membawa `merchant_id`; yang berlingkup toko membawa `store_id`, dengan foreign key komposit `(merchant_id, store_id)` seperti pola tabel lain. Semua jumlah `bigint` rupiah dengan `CHECK` (tidak ada `numeric` atau float).

1. `recon_uploads`: satu baris per berkas. `merchant_id`, `kind` (`midtrans_settlement` atau `bank_statement`), `store_id` null, `integration_id` null (Midtrans), `bank_account_id` null (bank), `file_sha256`, `byte_size`, `row_count`, `ok_count`, `error_count`, `column_map jsonb` (pemetaan yang dipakai), `uploaded_by` (membership), `created_at`, `raw_expires_at`, `raw_deleted_at`. `UNIQUE (merchant_id, kind, file_sha256)`: unggah ulang berkas yang sama mengembalikan unggahan lama, tidak menambah apa pun.
2. `recon_bank_accounts`: rekening yang dipakai merchant. `merchant_id`, `label`, `bank_name`, `account_last4` (hanya empat digit terakhir; nomor lengkap tidak disimpan, R-REK-09), `column_map jsonb` (pemetaan terakhir, dapat diubah), `is_active`.
3. `recon_settlement_lines`: baris laporan Midtrans (laporan transaksi atau payout report; kolom `source` membedakan) yang dinormalisasi. `merchant_id`, `upload_id`, `row_no`, `row_hash`, `provider_order_id`, `provider_transaction_id`, `payment_type`, `gross_amount`, `fee_amount` **NULL bila laporan tidak memuatnya** (bukan 0, R-REK-10), `net_amount`, `settled_on date`, `status_raw`. `UNIQUE (merchant_id, row_hash)` dengan `row_hash` = sha256 dari bidang yang dinormalisasi (tanpa `row_no`), jadi baris yang sama di berkas lain (periode tumpang tindih) tidak ganda.
4. `recon_bank_lines`: mutasi masuk yang dinormalisasi. `merchant_id`, `bank_account_id`, `upload_id`, `row_no`, `row_hash`, `posted_on date`, `amount` (kredit saja; debit dilewati dan dihitung), `description_masked`, `reference`. Unik `(merchant_id, bank_account_id, row_hash)`. Dua mutasi sungguhan yang identik (sama tanggal, jumlah, deskripsi) harus tetap dua baris: `row_hash` memasukkan nomor urut kemunculan di dalam berkas (`occurrence`), bukan `row_no`, supaya unggah ulang tetap idempoten dan dua mutasi kembar tidak digabung.
5. `recon_matches`: hasil pencocokan, satu baris per satuan yang dicocokkan di setiap tingkat. `merchant_id`, `store_id`, `level` (1, 2, 3), `payment_id` null, `settlement_line_id` null, `bank_line_id` null, `status` (`cocok`, `selisih_jumlah`, `belum_masuk_bank`, `tidak_dikenal`, `refund_chargeback`, `dikecualikan`), `expected_amount`, `actual_amount`, `diff_amount`, `reason_code`, `matched_at`, `computed_version`. Hasil adalah turunan dan dapat dihitung ulang; kunci unik per sumber (misalnya `(merchant_id, level, payment_id)`) membuat penghitungan ulang menimpa, bukan menggandakan.
6. `recon_resolutions`: tandai-selesai manual (R-REK-06). `merchant_id`, `match_key`, `note`, `resolved_by`, `resolved_at`. Hanya menyembunyikan dari daftar "perlu perhatian"; tidak mengubah `status` atau angka.
7. `recon_alerts`: peringatan terkirim (R-REK-08). `merchant_id`, `match_key`, `sent_at`; `UNIQUE (merchant_id, match_key)` menjamin satu kali per kejadian.
8. `recon_settings` (satu baris per merchant, dan `recon_late_rules` untuk batas per metode; dipastikan saat membangun): **batas terlambat settlement adalah pengaturan, tidak di-hardcode** (R-REK-02): `late_days_default` (bawaan 3 hari kerja, kode hanya menyediakan nilai bawaan ini saat baris dibuat) dan satu baris `recon_late_rules (merchant_id, payment_group, late_days)` per kelompok metode bila merchant ingin beda (QRIS, e-wallet, virtual account, kartu; kelompok dari `payment_type`). Juga `alert_amount` (bawaan 50.000) dan `alert_days` (bawaan 5), diubah di layar oleh `recon.upload`/Owner. Penghitungan ulang memakai nilai pengaturan saat itu dan menyimpan `computed_version`. Bawaan hanya untuk merchant yang membuka fitur; tidak ada merchant lama yang berubah.

Cakupan toko: tingkat 1 dan 2 punya `store_id` dari pesanan. Tingkat 3 (bank) berlingkup merchant karena satu rekening bisa menampung banyak toko; layar menyaring per toko lewat settlement yang sudah terhubung ke pesanan.

### Idempotensi unggahan

Dua lapis, sesuai R-REK-04. Per berkas: `file_sha256` pada `recon_uploads`; unggahan ulang menjawab "berkas ini sudah diunggah pada <tanggal>" tanpa menulis apa pun. Per baris: `row_hash` unik, jadi berkas berbeda yang tumpang tindih tidak menggandakan. Seluruh impor satu transaksi dengan `pg_advisory_xact_lock` per merchant dan jenis, supaya dua unggahan bersamaan tidak berlomba. Baris rusak masuk laporan per baris (nomor baris, alasan) dan tidak menggagalkan berkas; laporan itu disimpan di `recon_uploads` (ringkas, maksimal 200 baris contoh) supaya bisa dibuka lagi.

## Format CSV (ASUMSI, bukan format bank tertentu)

Tidak ada format bank atau laporan settlement Midtrans yang dipastikan. Rencana ini tidak mengarang kolom satu bank pun. Yang dibangun adalah **pemetaan kolom yang dapat diatur**:

- Pembaca CSV generik: pemisah koma atau titik koma (terdeteksi dari baris pertama), UTF-8 dengan atau tanpa BOM, baris judul dipilih pengguna ("mulai dari baris ke-N"), kutip ganda standar. Format `.xlsx` tidak didukung di bagian ini.
- Pemetaan: pengguna memilih untuk tiap bidang wajib kolom mana di berkasnya. Bank: tanggal, jumlah kredit (atau kolom kredit dan debit terpisah, atau satu kolom bertanda), deskripsi, referensi (opsional). Settlement Midtrans: order id, jumlah kotor, biaya (opsional), jumlah bersih, tanggal settlement, tipe pembayaran (opsional), id transaksi (opsional).
- Pengaturan format angka dan tanggal per pemetaan: pemisah ribuan dan desimal (titik atau koma; "1.234.567" dan "1,234,567.00" sama-sama ada di ekspor Indonesia), format tanggal (`DD/MM/YYYY`, `YYYY-MM-DD`, `DD-MMM-YYYY`). Pemetaan disimpan di `recon_bank_accounts.column_map` dan dipakai lagi; pratinjau lima baris pertama ditampilkan sebelum impor dimulai.
- Konversi uang: satu fungsi murni `parseRupiah(text, {thousands, decimal})` yang bekerja pada string, menolak pecahan selain `,00`/`.00`, menolak tanda mata uang ganda, tidak pernah memakai `Number` atau `parseFloat`. "Rp 1.234.567,00" menjadi `1234567`; "1234567.50" ditolak sebagai baris rusak (rupiah tidak punya sen, R-REK-01). Pola ini mengikuti `parseMidtransGrossAmount` di `src/server/payments/midtrans/money.ts`, yang bisa dipakai ulang bila cocok.
- Bank pertama dan nama kolom laporan Midtrans ditentukan dari berkas contoh asli yang diminta ke owner. Sampai berkas datang, semua nama kolom di rencana ini ASUMSI dan pengguna memetakan sendiri; setelah datang, bagian (b) dan (c) menambah **preset** pemetaan (data, bukan kode) yang ditulis dari berkas asli dan diuji dengan berkas itu (data disamarkan) sebagai fixture.
- Unggahan Midtrans menerima laporan transaksi dan payout report; keduanya dipetakan ke baris yang sama. Payout report adalah sumber biaya (MDR dan biaya transaksi); bila hanya laporan transaksi yang diunggah dan tanpa kolom biaya, biaya kosong dan tertulis.

## Algoritma pencocokan

Fungsi murni di `src/lib/recon/` (tanpa akses DB, mudah diuji) dipanggil oleh layanan di `src/server/recon/`. Tidak ada float; selisih adalah selisih integer.

**Tingkat 1, pesanan ke transaksi Midtrans** (bagian a, tanpa unggahan). Untuk setiap `payments` berstatus `paid` pada rentang tanggal (pesanan non-uji, `integration_id` terisi, bukan pembayaran QRIS Counter yang tak punya settlement terpisah bila ternyata sama; lihat pertanyaan terbuka) cari `webhook_events` bertanda tangan sah dengan `order_id` yang sama:
- `cocok`: ada notifikasi sah, `transaction_status` bernilai paid (`settlement`, atau `capture` dengan fraud `accept`), `gross_amount` (diparse integer) sama dengan `payments.amount`, dan `provider_ref` sama dengan `transaction_id`.
- `selisih_jumlah`: jumlah kotor notifikasi berbeda dari `payments.amount`.
- `tidak_dikenal`: notifikasi sah untuk `order_id` yang tak ada di `payments` merchant ini.
- `refund_chargeback`: ada `refunds` berstatus `succeeded` untuk pembayaran itu, atau status notifikasi `refund`/`partial_refund`/`chargeback`.
- `dikecualikan`: pesanan uji (tidak tampil di daftar; hanya dihitung bila pengguna meminta, atau tidak sama sekali: ikut ADR-058 supaya tidak tampil).
Pesanan dengan `payments.status = paid` tanpa notifikasi (mungkin dibayar lewat pemeriksaan status server) tidak otomatis salah: statusnya `cocok` bila `provider_ref` terisi dan jumlah sama, dengan `reason_code = 'tanpa_notifikasi'`.

**Tingkat 2, transaksi ke settlement Midtrans** (bagian b). Kunci pencocokan utama `provider_order_id` = `payments.id`. Cadangan bila kolom id order tidak ada di laporan: `provider_transaction_id` = `payments.provider_ref`. Tanpa kunci, tidak ada tebakan dari jumlah saja untuk tingkat ini.
- `cocok`: jumlah kotor settlement = `payments.amount`.
- `selisih_jumlah`: jumlah kotor berbeda. Rumus biaya: bila `fee_amount` ada, `gross - fee` harus sama dengan `net`; bila tidak sama, `selisih_jumlah` dengan alasan "bersih tidak sama dengan kotor dikurangi biaya". Toleransi biaya MDR hanya berlaku untuk perbandingan **bersih terhadap perkiraan**, dan hanya bila merchant mengisi persentase atau tarif tetap per metode (lihat pertanyaan terbuka): `|net - (gross - perkiraan_biaya)| <= toleransi` dengan toleransi bawaan **Rp 0** (R-REK-01: tidak ada pembulatan diam-diam). Tanpa tarif, biaya yang dilaporkan Midtrans dipakai apa adanya, dan bila laporan tidak memuat biaya kolom "potongan" kosong dan tertulis "tidak ada di laporan".
- `belum_masuk_bank` bukan status tingkat 2. Pembayaran lunas tanpa baris settlement setelah batas hari (H+3 hari kerja, R-REK-02, `late_days_default`/`recon_late_rules`) berstatus `belum_masuk_bank`; sebelum batas, tetap "menunggu" (bukan masalah, tidak tampil di daftar perhatian).
- `tidak_dikenal`: baris settlement yang `provider_order_id` dan `provider_transaction_id`-nya tidak ada di `payments` merchant. Baris settlement ganda untuk satu pembayaran (dua baris, bukan hasil `row_hash` sama) ditandai `selisih_jumlah` dengan alasan "tercatat dua kali".
- Hari kerja: Senin sampai Jumat dikurangi hari libur yang tersimpan; ASUMSI bahwa libur nasional ditangani sederhana (kalender libur nasional bisa belum ada; bila belum, akhir pekan saja dan tertulis).

**Tingkat 3, settlement ke mutasi bank** (bagian c). Midtrans mentransfer total per periode, jadi unit yang dicocokkan adalah satu **kelompok settlement** = baris tingkat 2 dengan `settled_on` yang sama (atau satu payout bila berkas contoh asli ternyata punya id payout atau tanggal transfer; ASUMSI sampai berkas ada), jumlah bersih dijumlahkan. Mutasi bank dicari:
1. Jumlah kredit sama persis dengan jumlah bersih kelompok.
2. `posted_on` dalam jendela `settled_on` sampai `settled_on` ditambah batas terlambat (pengaturan merchant, per metode) dalam hari kerja (jendela dimulai dari `settled_on`, bukan sebelum).
3. Deskripsi/referensi mengandung penanda Midtrans bila pemetaan menyediakan kata kunci (opsional, dipakai hanya untuk memilih di antara kandidat sama-jumlah).
Satu mutasi hanya boleh dipakai satu kelompok. Bila ada beberapa kandidat sama-jumlah, pilih yang tanggalnya terdekat setelah `settled_on`, lalu yang referensinya cocok, lalu yang baris berkasnya paling awal; hasil dipilih dengan urutan tetap sehingga penghitungan ulang menghasilkan hal yang sama.
- `cocok`: tepat satu mutasi, jumlah sama.
- `selisih_jumlah`: ada mutasi dalam jendela dengan deskripsi Midtrans tetapi jumlahnya berbeda; selisihnya (integer, bertanda) ditampilkan.
- `belum_masuk_bank`: tidak ada mutasi dalam jendela dan hari ini sudah lewat batas.
- `tidak_dikenal`: mutasi kredit yang deskripsinya memuat penanda Midtrans tetapi tidak cocok dengan kelompok mana pun. Kredit bank lain yang bukan Midtrans diabaikan, bukan masalah (rekening juga menerima uang lain).
- Satu mutasi gabungan untuk beberapa hari settlement tidak dicocokkan di fase ini; muncul sebagai `tidak_dikenal` dan `belum_masuk_bank`, dan ini pertanyaan terbuka.

Status gabungan satu pembayaran di daftar adalah yang terburuk dari tiga tingkatnya, dengan urutan: `selisih_jumlah` / `tidak_dikenal` / `refund_chargeback` / `belum_masuk_bank` / `cocok`. Setiap baris menyimpan alasan sebagai kode; kalimat satu baris dibuat di layar, bukan di basis data.

## Layar Studio

Nav: entri "Rekonsiliasi" di grup **Uang** (`src/lib/studio/nav.ts`), sesudah "Laporan", berikon dekoratif dengan kata; `when: reports` (izin lihat). Halaman `/studio/.../reconciliation`:

1. Kartu ringkas: "Cocok", "Belum cocok", "Nilai belum masuk" (rupiah). Rentang tanggal dan toko di atasnya.
2. "Perlu perhatian": daftar dengan alasan satu kalimat ("Masuk Rp 98.000, seharusnya Rp 100.000" / "Belum masuk bank, sudah 4 hari kerja"), tombol "Tandai sudah dijelaskan" (mencatat siapa dan kapan).
3. "Unggah berkas": dua blok (settlement Midtrans, mutasi bank), petunjuk di mana mengunduh, pemilih pemetaan kolom dengan pratinjau, hasil per baris (diterima, rusak, ganda dilewati). Blok bank tersembunyi untuk yang tak punya izin unggah.
4. Kata sederhana, bukan istilah akuntansi: "uang masuk", "potongan", "belum masuk rekening". Desain lengkap menunggu desainer (urutan serah 2); rencana ini hanya menetapkan data yang layar butuhkan.

Tingkat 1 tampil sejak bagian (a) tanpa unggahan; blok unggah menyusul di (b) dan (c).

**Ringkasan harian** (bagian d): satu baris ketujuh bersyarat di `content.ts`, hanya bila ada settlement yang belum cocok: "Settlement belum cocok: 3, Rp 412.000." Tanpa selisih, baris itu tidak ada dan pesan tetap enam baris (R-REK-07). Ia ditaruh sebelum "Saran" dan jadi kandidat pangkas pertama di batas 1.024 karakter bersama tautan bila perlu; ia tidak menggeser enam baris yang ada. Fakta dari `facts.ts`, merchant seluruh toko. **Peringatan** (R-REK-08): selisih di atas ambang atau terlambat lewat ambang dikirim sekali per kejadian (`recon_alerts` unik), lewat jalur dan jam ringkasan yang sama (tidak ada pesan terpisah di luar jam kirim).

## Izin peran

Dua izin baru di `src/server/staff/roles.ts`, sebagai tambahan, bukan menggantikan: `recon.read` (lihat Rekonsiliasi; diberikan ke peran yang sudah punya `report.read` di semua toko: Owner, admin merek), dan `recon.upload` (unggah dan hapus berkas, ubah pemetaan, tandai selesai; Owner saja secara bawaan, sempit karena berkas bank sensitif, R-REK-05). Cek di server function dan halaman (pola `payment.config`), 404 untuk yang tak punya. Manajer toko dengan `report.read` terbatas tidak melihat tingkat 3 (rekening berlingkup merchant), mirip aturan ringkasan harian. Nama izin final dikonfirmasi saat membangun.

## Keamanan

- **Validasi unggahan** di server: batas ukuran 5 MB (diterapkan pada aliran, bukan header), maksimal 50.000 baris, ekstensi `.csv` dan tipe teks, deteksi UTF-8 (BOM dibuang; encoding lain ditolak dengan pesan), penolakan byte NUL, panjang kolom dibatasi, penolakan sel yang mulai `=`, `+`, `-`, `@` hanya saat nanti diekspor (kita tidak mengekspor di fase ini; tetap dicatat). Pembatasan laju unggah per merchant.
- **Penyimpanan mentah dengan redaksi**: isi berkas mentah tidak disimpan sebagai blob di basis data. Yang disimpan hanya baris yang dinormalisasi; deskripsi bank disamarkan (nomor panjang disamarkan kecuali empat digit terakhir, nama orang tidak dipakai untuk pencocokan). Bila owner butuh berkas mentah untuk audit, disimpan terenkripsi (pola `PAYMENT_SECRETS_KEY`, ADR-034) dengan `raw_expires_at`; **default tidak menyimpan** sampai retensi diputuskan (pertanyaan terbuka). Log tidak pernah memuat isi baris, nomor rekening, atau header otorisasi.
- **Nomor rekening**: hanya `account_last4`; tampil sebagai `••••1234`.
- **Lingkup merchant**: setiap query memakai `merchant_id` dari sesi, tidak pernah dari parameter; `upload_id`/`match_key` dari klien diperiksa terhadap merchant sebelum dipakai.
- Rekonsiliasi hanya membaca tabel pesanan dan pembayaran; kode di `src/server/recon/` tidak memanggil fungsi tulis pesanan/pembayaran, dijaga uji (impor tidak boleh menyentuh modul tulis).
- Tidak ada ketergantungan ke SDK Midtrans; pembaca format settlement Midtrans ada di `src/server/payments/midtrans/`, mesin pencocokan netral.

## Units (urutan bagian PR)

Empat bagian (maksimal 5; ini sesuai pecahan a sampai d di spek). Masing-masing satu PR ke `main`, dibuka berurutan, tidak ditumpuk (git.md P4). Perkiraan baris kode tanpa tes dan tipe: sekitar 2.300 total; bagian yang menyentuh migrasi tetap di bawah 1.500 (process.md).

1. **(a) Tingkat 1 dari data yang ada** (~600 baris). Migrasi `recon_matches`, `recon_resolutions`, pengaturan batas; `src/lib/recon/level1.ts` (murni); `src/server/recon/level1.ts` (baca `payments`, `webhook_events`, `refunds`, saring `is_test`); izin `recon.read`; halaman Rekonsiliasi dengan kartu ringkas dan daftar; entri nav. Uji: konversi rupiah dari `gross_amount`, status per kasus, pesanan uji tak masuk, isolasi merchant, DB nyata.
2. **(b) Unggah settlement Midtrans** (~700 baris). Migrasi `recon_uploads`, `recon_settlement_lines`; pembaca CSV generik dan `parseRupiah`; pemetaan kolom dan pratinjau; layanan impor idempoten; pencocokan tingkat 2; `recon.upload`; layar pengaturan batas terlambat per metode. Uji: idempotensi berkas dan baris, baris rusak, biaya kosong bukan nol, selisih ditanam.
3. **(c) Unggah mutasi bank** (~600 baris). Migrasi `recon_bank_accounts`, `recon_bank_lines`; impor bank memakai pembaca yang sama; pencocokan tingkat 3; penyamaran rekening; preset bank menyusul sebagai data. Uji: dua mutasi kembar, jendela tanggal, `tidak_dikenal`, `belum_masuk_bank`.
4. **(d) Ringkasan dan peringatan** (~400 baris). Baris ketujuh bersyarat di ringkasan harian; `recon_alerts` dan pengirim sekali per kejadian; ambang bisa diatur. Uji: baris hanya saat ada, tetap enam baris tanpa selisih, 1.024 karakter, satu peringatan per kejadian, tick ulang tidak mengirim ganda.

Docs: ADR-087 di bagian (a) (diperbarui di tiap bagian bila rancangan berubah), ROADMAP bagian 7 dan GLOSSARY ("rekonsiliasi", "settlement", "mutasi").

## Definition of Done

- [ ] 100 persen pesanan online lunas (non-uji) pada rentang uji muncul dengan status tingkat 1 yang benar.
- [ ] Selisih tertanam (jumlah, hilang di bank, ganda, tidak dikenal, refund) semuanya terdeteksi dengan status tepat.
- [ ] Unggah berkas yang sama dua kali, dan berkas tumpang tindih, tidak mengubah hasil maupun jumlah baris.
- [ ] Pesanan uji tidak pernah masuk di tingkat mana pun.
- [ ] Tidak ada `number`/float di jalur uang; `parseRupiah` dan konversi `gross_amount` punya uji.
- [ ] Biaya yang tidak ada di laporan tampil kosong dan tertulis, tidak 0.
- [ ] Ringkasan harian hanya memuat baris settlement belum cocok saat ada; tanpa selisih tetap enam baris.
- [ ] Merchant A tidak pernah melihat atau memengaruhi data merchant B (baris, unggahan, pencocokan, tandai selesai).
- [ ] Rekonsiliasi tidak mengubah `orders`, `payments`, `refunds`, atau Laporan.

## Verification

`npx tsc --noEmit`, `npx eslint`, `npm run check`, `TEST_DATABASE_URL=… npx vitest run` pada PostgreSQL pribadi (semua suite, bukan hanya suite baru). Rencana tes:

- **Konversi uang**: `parseRupiah` (titik/koma sebagai pemisah, `Rp`, `,00`, pecahan ditolak, negatif, kosong, spasi, angka besar di atas 2^53 ditolak), `gross_amount` Midtrans ("45000.00", "45000"), tanpa float dibuktikan dengan uji pada nilai yang jadi salah di float.
- **Idempotensi**: berkas sama dua kali, berkas tumpang tindih, dua mutasi kembar tetap dua, dua unggahan bersamaan (kunci), penghitungan ulang pencocokan menghasilkan baris yang sama, peringatan sekali per kejadian.
- **Isolasi merchant**: dua merchant dengan `order_id`, jumlah, dan hash berkas yang sama tidak saling mencocokkan atau menolak; `upload_id` merchant lain ditolak.
- **DB nyata**: seluruh suite PostgreSQL, termasuk batas unik dan `CHECK`; guard diuji dengan merusaknya (hapus saringan `is_test`, hapus `merchant_id`, ubah `row_hash`).
- **Data selisih tertanam**: satu set berkas contoh (settlement dan bank sintetis, bukan format bank nyata) dengan jumlah salah, hilang di bank, baris ganda, tidak dikenal, refund.
- **Layar**: DOM (kata, `th scope`, ikon dekoratif, tombol tandai-selesai hanya untuk yang berizin), tangkapan layar lebar telepon.
- **Uji production** setelah merge dengan data nyata merchant uji; tidak ada uang sungguhan dipindahkan.

## Rollout

Migrasi aditif, jalan saat start (ADR-031), urutan berkas. Tanpa env baru (enkripsi berkas mentah, bila dipilih, memakai `PAYMENT_SECRETS_KEY` yang ada). Fitur tersembunyi di balik izin baru yang hanya Owner punya secara bawaan; tidak ada perubahan untuk merchant yang belum membukanya. Rollback lewat revert PR; tabel tetap, kode lama mengabaikannya. Tanpa pekerjaan terjadwal baru di (a) sampai (c); (d) memakai tick ringkasan harian yang ada.

## Pertanyaan terbuka untuk PM ordering

0. **Berkas contoh asli** (laporan transaksi, payout report, mutasi bank, data disamarkan) sudah diminta ke owner; kapan datang menentukan pemetaan bawaan, dan apakah payout report punya id atau tanggal transfer (menentukan unit tingkat 3).
1. **Bank pertama** dan contoh mutasi (diminta dari owner, dengan nomor rekening dihapus). Tanpa itu preset tidak dibuat dan pengguna memetakan kolom sendiri.
2. **Jadwal settlement per metode** (QRIS, e-wallet, VA): Midtrans tidak menerbitkannya; perlu satu pertanyaan ke PIC Midtrans Nostro (hari kerja, libur, jam batas). Akses laporan sudah jelas: tidak ada API, hanya unduhan dashboard. Siapa yang mengunduh tiap pekan (batas 30 hari dan 1 bulan terakhir) dan mengekstrak 7zip berpassword: staf Nostro atau Servana?
3. **Tarif MDR**: cukup memakai biaya yang dilaporkan Midtrans, atau perlu tarif per metode yang diisi merchant untuk menilai "biaya wajar"? Rencana: hanya biaya dilaporkan; toleransi bawaan Rp 0.
4. **Satu mutasi bank untuk beberapa settlement** (bank menggabung payout beberapa hari): didukung di fase ini atau ditunda? Rencana: ditunda, muncul sebagai belum cocok.
5. **Pembayaran QRIS di Counter** (`payments` dengan `device_id`, ADR di baris 449): ikut direkonsiliasi (settlement-nya lewat Midtrans yang sama) atau dikecualikan seperti tunai? Rencana: ikut, karena lewat Midtrans.
6. **Retensi berkas mentah**: tidak menyimpan sama sekali (bawaan rencana) atau simpan terenkripsi sekian hari untuk audit?
7. **Ambang peringatan** (Rp 50.000 atau H+5) dan **batas keterlambatan** (H+3 hari kerja): pakai asumsi spek? Hari libur nasional: akhir pekan saja dulu?
8. **Izin**: setuju `recon.read` mengikuti `report.read` semua toko dan `recon.upload` hanya Owner? Perlukah Manajer toko melihat sebagian (tingkat 1 per toko, tanpa bank)?
9. **Pesan peringatan**: lewat ringkasan harian saja (jam sama), atau perlu pesan terpisah segera untuk selisih besar?

## Rencana review

Satu kali tinjau: (1) `payments.fee_amount` default 0 mudah dikira "tanpa biaya"; rencana melarang membacanya sebagai MDR (R-REK-10). (2) `row_hash` tanpa nomor kemunculan akan menggabungkan dua mutasi kembar yang sah; ditambah `occurrence`. (3) Mencocokkan tingkat 2 dari jumlah saja menimbulkan salah cocok; dibatasi ke kunci order id atau id transaksi. (4) Berkas bank adalah data pribadi; bawaan tidak menyimpan mentah dan hanya empat digit rekening. (5) Penomoran: main sudah di 0107 dan PR terbuka mengambil 0107 sampai 0110, jadi nomor tidak dipilih di rencana ini. Temuan sampingan: migrasi #736 masih 0107 dan bentrok dengan main.
