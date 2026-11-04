# Rekonsiliasi QRIS lewat Midtrans, Fase 2 item 1 (#742)

Dasar: spek PM ordering `servana-fase2/02-rekonsiliasi-pembayaran.md` (R-REK-01 sampai R-REK-10, tujuh kriteria terima) dan keputusan owner 3 Nov 2026: "Pakai QR aja, nanti PG menyusul." Tahap pertama hanya QRIS lewat Midtrans; pencocokan dengan mutasi bank ditunda (bagian "Ditunda"). Rencana ini tidak menulis ulang spek; ia menambahkan apa yang dibutuhkan engineering. ADR yang dicadangkan: **ADR-089**. Ini rencana teknis, belum ada kode.

## Problem

Owner belum bisa melihat apakah setiap rupiah QRIS dari penjualan sudah dicairkan Midtrans, kapan, dan berapa potongannya (ROADMAP bagian 7, A12; PRD A12 dan A13 baris 2). Hasil yang dilihat: di Studio › Uang tab "Rekonsiliasi" berisi hitungan cocok dan belum cocok, daftar yang perlu ditindaklanjuti, dan satu baris di ringkasan harian WhatsApp saat ada pencairan yang belum cocok. Rekonsiliasi hanya membaca: tidak mengubah pesanan, pembayaran, atau Laporan. **Batas yang harus jujur di layar:** tanpa mutasi bank, rekonsiliasi membuktikan uang sudah dicairkan oleh Midtrans (payout report), bukan bahwa uangnya sudah tiba di rekening.

## Desain (Figcraft)

Semua desain dibuat dan disimpan di Figcraft: https://figcraft.instantserver.dev/. Tautan hanya-lihat per halaman kanvas ada di `/mnt/project-files/servana-design/figcraft-tautan.md` (memuat token, jangan disalin ke GitHub atau chat). Halaman untuk rencana ini: "Fase 2" (cari frame rekonsiliasi).

## Ruang lingkup

Masuk (tahap pertama): pembayaran QRIS lewat Midtrans. E-wallet dan virtual account Midtrans ikut bila laporannya sama bentuk. Dua tingkat pencocokan: (1) pesanan ke transaksi Midtrans, dari notifikasi yang sudah tersimpan; (2) transaksi ke laporan transaksi dan payout report Midtrans yang diunggah.

Tidak dicakup: tunai dan EDC, settlement ojol, refund otomatis (ADR-074 sudah ada), API laporan Midtrans (tidak ada di dokumentasi publik; unggah CSV adalah satu-satunya jalur, thread INTEGRASI 3 Nov 2026), perubahan status pesanan atau pembayaran, impor ke akuntansi. **Ditunda, bukan dibuang:** pencocokan dengan mutasi bank (tingkat 3), unggah CSV bank, rekening bank, API bank, dan payment gateway lain (Xendit dan seterusnya). Alasan: keputusan owner 3 Nov; bank pertama dan format mutasinya belum diketahui; QRIS lewat Midtrans sudah punya semua data di sisi kita. Model data di bawah dirancang supaya sumber settlement baru ditambahkan tanpa mengubah tabel hasil.

## Research (data yang sudah ada)

- **Notifikasi Midtrans tersimpan.** `webhook_events` (`db/migrations/0001_initial_schema.sql:884`): `integration_id`, `external_event_id`, `payload jsonb` yang sudah diredaksi `redactMidtransPayload` (`src/server/payments/midtrans/notification.ts`), `signature_valid`, `processed_at`, `error`. Karena seluruh badan disimpan kecuali kunci rahasia, bidang seperti `transaction_time`, `settlement_time`, `payment_type`, `gross_amount` ada di `payload`. ASUMSI: bidang itu hadir di setiap notifikasi (dokumentasi publik Midtrans); `parseMidtransNotification` hanya membaca enam bidang, jadi bidang lain tidak divalidasi saat ini.
- **Tabel `payments`** (`0001_initial_schema.sql:801`): `amount bigint` (rupiah bulat), `fee_amount bigint NOT NULL DEFAULT 0`, `status`, `provider_ref` (id transaksi Midtrans, unik per `integration_id`), `idempotency_key` (id pembayaran = `order_id` Midtrans, ADR-034), `paid_at`, `integration_id`. Tidak ada `merchant_id` langsung: lingkup merchant lewat `orders` atau `integrations`. Satu-satunya pemakai `fee_amount` hari ini adalah penutupan hari Counter (`src/server/counter/day-close.ts:141`), dan tidak ada kode yang mengisinya dari Midtrans. Jadi `fee_amount = 0` tidak berarti "tanpa biaya" (R-REK-10): rekonsiliasi tidak boleh membaca kolom itu sebagai MDR.
- **Refund** punya tabel sendiri (`refunds`, `payment_id`, `status`, `provider_ref`); dipakai untuk status "refund atau chargeback".
- **Pesanan uji**: `orders.is_test` (migrasi 0048, ADR-058). `ordersWhere` (`src/server/reports/scope.ts:34`) sudah membuang pesanan uji untuk semua laporan; tingkat 1 memakai aturan yang sama.
- **Ringkasan harian (#153, ADR-054)**: enam baris tetap, urutan tetap, dipangkas ke 1.024 karakter (`src/lib/owner-summary/content.ts`), fakta dari `src/server/owner-summary/facts.ts`, hanya untuk staf dengan `report.read` di semua toko, dikirim lewat OpenWA (ADR-073). Baris ketujuh bersyarat belum ada; "Saran" dipilih dengan urutan prioritas tetap.
- **Nav Studio**: grup "Uang" di `src/lib/studio/nav.ts:118` (Laporan, Laba rugi, Biaya operasional, Shift kasir, Pembayaran, Pajak & biaya). Izin `report.read` memuat grup laporan; `payment.config` untuk Pembayaran; `integration.manage` untuk kunci Midtrans.
- **Sumber laporan Midtrans (temuan INTEGRASI, `servana-integrasi/02-rekonsiliasi-midtrans.md`, dari dokumentasi publik).** Dua laporan diunduh dari dashboard (MAP), bukan lewat API: (1) laporan transaksi (Transactions, ekspor CSV atau Excel, kolom dipilih pengguna, saring per tanggal settlement lewat "more filter", maksimal 30 hari per unduhan, hanya data 1 bulan terakhir); (2) payout report (Billings, Transfer History; memuat MDR dan biaya transaksi per transaksi; dikirim ke email login sebagai 7zip berpassword, Excel kedaluwarsa 3 jam). Nama kolom persis dan jadwal settlement per metode **belum terbukti** (ASUMSI). Berkas contoh asli (laporan transaksi, payout report, mutasi bank) sedang diminta ke owner dan akan ditaruh di `servana-integrasi/contoh/`; pemetaan bawaan ditulis dari berkas itu, bukan dari asumsi. Implikasi: staf harus mengekstrak 7zip lebih dulu (unggahan hanya `.csv`, petunjuknya ditulis di layar), unduhan 30 hari berarti unggahan berulang yang tumpang tindih (idempotensi per baris wajib), dan Midtrans mentransfer total per periode, jadi mutasi bank dicocokkan lewat jumlah bersih dan tanggal, bukan order id.
- **Belum ada**: kode impor CSV, tabel hasil rekonsiliasi, format laporan Midtrans. Formatnya **tidak diketahui** dan ditandai ASUMSI di bawah.

## Principles that apply

`data-security.md` (query berlingkup merchant, redaksi, retensi), `testing.md` (uji PostgreSQL nyata, guard diuji dengan merusaknya), `code.md`, `frontend.md` (tabel `th scope`, kata membawa makna, ikon dekoratif), `process.md` (jalur berisiko: uang dan migrasi, rencana wajib, PR di bawah ukuran). CLAUDE.md: rupiah integer, validasi di setiap batas, simpan peristiwa mentah dengan redaksi, idempotensi, tidak ada ketergantungan UI ke SDK Midtrans (format laporan Midtrans dibaca di `src/server/payments/midtrans/`, pencocokan netral).

## Model data usulan

Nomor migrasi dan ADR (dicek 3 Nov 2026): main sudah di migrasi **0107**; PR terbuka mengambil 0107 sampai 0111. Rencana ini tidak mengambil nomor migrasi: PR kode memilih nomor bebas pertama, **0112 atau lebih**, setelah memverifikasi ulang `origin/main` dan PR terbuka. ADR-086 dan ADR-087 dipakai #740, ADR-088 dipakai #736; rekonsiliasi memakai **ADR-089** (order WA + agen AI ADR-090, CRM lewat WhatsApp ADR-091). Migrasi tidak pernah mengubah migrasi terapan; selesai migrasi jalankan `npm run db:types`.

Semua tabel membawa `merchant_id`; yang berlingkup toko membawa `store_id`, dengan foreign key komposit `(merchant_id, store_id)` seperti pola tabel lain. Semua jumlah `bigint` rupiah dengan `CHECK` (tidak ada `numeric` atau float).

1. `recon_uploads`: satu baris per berkas. `merchant_id`, `source` (teks, bebas diperluas: sekarang `midtrans`; kelak `bank:<id>` atau `xendit`, tanpa mengubah tipe), `report_kind` (`transaction_report` atau `payout_report` untuk Midtrans), `store_id` null, `integration_id` null (gateway), `file_sha256`, `byte_size`, `row_count`, `ok_count`, `error_count`, `column_map jsonb` (pemetaan yang dipakai), `uploaded_by` (membership), `created_at`. `UNIQUE (merchant_id, source, report_kind, file_sha256)`: unggah ulang berkas yang sama mengembalikan unggahan lama, tidak menambah apa pun.
2. `recon_settlement_lines`: baris laporan sumber settlement yang dinormalisasi, **netral sumber** (Midtrans sekarang; gateway lain atau bank kelak menulis ke tabel yang sama dengan `source` berbeda). Kolom `source`/`report_kind` membedakan laporan transaksi dan payout report. `merchant_id`, `upload_id`, `row_no`, `row_hash`, `provider_order_id`, `provider_transaction_id`, `payment_type`, `gross_amount`, `fee_amount` **NULL bila laporan tidak memuatnya** (bukan 0, R-REK-10), `net_amount`, `settled_on date`, `status_raw`. `UNIQUE (merchant_id, row_hash)` dengan `row_hash` = sha256 dari bidang yang dinormalisasi (tanpa `row_no`), jadi baris yang sama di berkas lain (periode tumpang tindih) tidak ganda.
3. `recon_matches`: hasil pencocokan, satu baris per pembayaran atau baris sumber. `merchant_id`, `store_id`, `level` (1 atau 2 sekarang; `3` dicadangkan untuk bank, tanpa `CHECK` yang menutupnya), `payment_id` null, `settlement_line_id` null, `source_line_id` null untuk sumber lain kelak, `status` (`cocok`, `selisih_jumlah`, `belum_dicairkan`, `tidak_dikenal`, `refund_chargeback`, `dikecualikan`), `expected_amount`, `actual_amount`, `diff_amount`, `reason_code`, `matched_at`, `computed_version`. Hasil adalah turunan dan dapat dihitung ulang; kunci unik per sumber (misalnya `(merchant_id, level, payment_id)`) membuat penghitungan ulang menimpa, bukan menggandakan.
4. `recon_column_maps`: pemetaan kolom terakhir yang dipakai, satu baris per `(merchant_id, source, report_kind)`: `map jsonb` (kolom, baris judul, pemisah angka, format tanggal), `updated_by`, `updated_at`. Dipakai lagi pada unggahan berikutnya; `recon_uploads.column_map` menyimpan salinan yang dipakai berkas itu. Tidak ada nama kolom di kode.
5. `recon_resolutions`: tandai-selesai manual (R-REK-06). `merchant_id`, `match_key`, `note`, `resolved_by`, `resolved_at`. Hanya menyembunyikan dari daftar "perlu perhatian"; tidak mengubah `status` atau angka.
6. `recon_alerts`: kejadian yang sudah masuk ringkasan harian (R-REK-08). `merchant_id`, `match_key`, `included_at`; `UNIQUE (merchant_id, match_key)` menjamin satu kali per kejadian. Peringatan hanya baris di ringkasan, bukan pesan terpisah.
7. `recon_settings` (satu baris per merchant, dan `recon_late_rules` untuk batas per metode; dipastikan saat membangun): **batas terlambat settlement adalah pengaturan, tidak di-hardcode** (R-REK-02): `late_days_default` (bawaan 3 hari kerja, kode hanya menyediakan nilai bawaan ini saat baris dibuat) dan satu baris `recon_late_rules (merchant_id, payment_group, late_days)` per kelompok metode bila merchant ingin beda (QRIS, e-wallet, virtual account, kartu; kelompok dari `payment_type`). Juga `alert_amount` (bawaan 50.000) dan `alert_days` (bawaan 5), diubah di layar oleh `recon.upload`/Owner. Penghitungan ulang memakai nilai pengaturan saat itu dan menyimpan `computed_version`. Bawaan hanya untuk merchant yang membuka fitur; tidak ada merchant lama yang berubah.

Cakupan toko: tingkat 1 dan 2 punya `store_id` dari pesanan.

### Idempotensi unggahan

Dua lapis, sesuai R-REK-04. Per berkas: `file_sha256` pada `recon_uploads`; unggahan ulang menjawab "berkas ini sudah diunggah pada <tanggal>" tanpa menulis apa pun. Per baris: `row_hash` unik, jadi berkas berbeda yang tumpang tindih tidak menggandakan. Seluruh impor satu transaksi dengan `pg_advisory_xact_lock` per merchant dan jenis, supaya dua unggahan bersamaan tidak berlomba. Baris rusak masuk laporan per baris (nomor baris, alasan) dan tidak menggagalkan berkas; laporan itu disimpan di `recon_uploads` (ringkas, maksimal 200 baris contoh) supaya bisa dibuka lagi.

## Format CSV Midtrans (ASUMSI)

Tidak ada format laporan Midtrans yang dipastikan (dokumentasi tidak mencantumkan nama kolom). Rencana ini tidak mengarang kolom. Yang dibangun adalah **pemetaan kolom yang dapat diatur**, dengan pembaca dan pemetaan yang tidak tahu sumbernya, sehingga sumber lain memakai mesin yang sama:

- Pembaca CSV generik: pemisah koma atau titik koma (terdeteksi dari baris pertama), UTF-8 dengan atau tanpa BOM, baris judul dipilih pengguna ("mulai dari baris ke-N"), kutip ganda standar. Format `.xlsx` tidak didukung di bagian ini (lihat pertanyaan terbuka 2).
- Pemetaan: pengguna memilih untuk tiap bidang wajib kolom mana di berkasnya. Midtrans: order id, jumlah kotor, biaya MDR dan biaya transaksi (opsional), jumlah bersih, tanggal settlement, tipe pembayaran (opsional), id transaksi (opsional). Pemetaan disimpan per `source` + `report_kind` (`recon_column_maps`).
- Pengaturan format angka dan tanggal per pemetaan: pemisah ribuan dan desimal (titik atau koma; "1.234.567" dan "1,234,567.00" sama-sama ada di ekspor Indonesia), format tanggal (`DD/MM/YYYY`, `YYYY-MM-DD`, `DD-MMM-YYYY`). Pemetaan disimpan di `recon_column_maps` per `source` + `report_kind` dan dipakai lagi; pratinjau lima baris pertama ditampilkan sebelum impor dimulai.
- Konversi uang: satu fungsi murni `parseRupiah(text, {thousands, decimal})` yang bekerja pada string, menolak pecahan selain `,00`/`.00`, menolak tanda mata uang ganda, tidak pernah memakai `Number` atau `parseFloat`. "Rp 1.234.567,00" menjadi `1234567`; "1234567.50" ditolak sebagai baris rusak (rupiah tidak punya sen, R-REK-01). Pola ini mengikuti `parseMidtransGrossAmount` di `src/server/payments/midtrans/money.ts`, yang bisa dipakai ulang bila cocok.
- Nama kolom laporan Midtrans ditentukan dari berkas contoh asli yang sedang diminta ke owner (laporan transaksi dan payout report). Sampai berkas datang, semua nama kolom di rencana ini ASUMSI dan pengguna memetakan sendiri; setelah datang, bagian (b) menambah **preset** pemetaan (data, bukan kode), diuji dengan berkas itu (data disamarkan) sebagai fixture.
- Unggahan Midtrans menerima laporan transaksi dan payout report; keduanya dipetakan ke baris yang sama. Payout report adalah sumber biaya (MDR dan biaya transaksi); bila hanya laporan transaksi yang diunggah dan tanpa kolom biaya, biaya kosong dan tertulis.

## Algoritma pencocokan

Fungsi murni di `src/lib/recon/` (tanpa akses DB, mudah diuji) dipanggil oleh layanan di `src/server/recon/`. Tidak ada float; selisih adalah selisih integer.

**Tingkat 1, pesanan ke transaksi Midtrans** (bagian a, tanpa unggahan). Untuk setiap `payments` berstatus `paid` pada rentang tanggal (pesanan non-uji, `integration_id` terisi, yaitu lewat Midtrans; pembayaran QRIS Counter lewat Midtrans ikut, keputusan PM; QRIS statis dan EDC di luar Midtrans tidak ikut) cari `webhook_events` bertanda tangan sah dengan `order_id` yang sama:
- `cocok`: ada notifikasi sah, `transaction_status` bernilai paid (`settlement`, atau `capture` dengan fraud `accept`), `gross_amount` (diparse integer) sama dengan `payments.amount`, dan `provider_ref` sama dengan `transaction_id`.
- `selisih_jumlah`: jumlah kotor notifikasi berbeda dari `payments.amount`.
- `tidak_dikenal`: notifikasi sah untuk `order_id` yang tak ada di `payments` merchant ini.
- `refund_chargeback`: ada `refunds` berstatus `succeeded` untuk pembayaran itu, atau status notifikasi `refund`/`partial_refund`/`chargeback`.
- `dikecualikan`: pesanan uji. Tidak dimuat sama sekali di daftar dan hitungan (saringan `is_test` seperti `ordersWhere`, ADR-058); status ini hanya ada di model sebagai nilai yang tidak pernah ditulis untuk tampilan.
Pesanan dengan `payments.status = paid` tanpa notifikasi (mungkin dibayar lewat pemeriksaan status server) tidak otomatis salah: statusnya `cocok` bila `provider_ref` terisi dan jumlah sama, dengan `reason_code = 'tanpa_notifikasi'`.

**Tingkat 2, transaksi ke settlement Midtrans** (bagian b). Kunci pencocokan utama `provider_order_id` = `payments.id`. Cadangan bila kolom id order tidak ada di laporan: `provider_transaction_id` = `payments.provider_ref`. Tanpa kunci, tidak ada tebakan dari jumlah saja untuk tingkat ini.
- `cocok`: jumlah kotor settlement = `payments.amount`.
- `selisih_jumlah`: jumlah kotor berbeda. Rumus biaya: bila laporan memuat biaya, `gross - biaya` harus sama dengan `net`; bila tidak sama, `selisih_jumlah` dengan alasan "bersih tidak sama dengan kotor dikurangi biaya". Biaya MDR hanya dari laporan Midtrans (keputusan PM): tidak ada tabel tarif per metode dan tidak ada perkiraan biaya. Toleransi selisih biaya **Rp 0** (R-REK-01: tidak ada pembulatan diam-diam). Bila laporan tidak memuat biaya, kolom "potongan" kosong dan tertulis "tidak ada di laporan"; `payments.fee_amount` tidak dibaca.
- `belum_dicairkan`: pembayaran lunas yang belum ada di payout report setelah batas terlambat (R-REK-02, pengaturan per merchant dan per metode, bawaan H+3 hari kerja) berstatus `belum_dicairkan`; sebelum batas, tetap "menunggu" (tidak tampil di daftar perhatian). Artinya "belum ada di payout report Midtrans", bukan "belum masuk rekening".
- `tidak_dikenal`: baris laporan yang `provider_order_id` dan `provider_transaction_id`-nya tidak ada di `payments` merchant. Dua baris dengan isi berbeda untuk satu pembayaran (baris yang identik persis satu `row_hash`, jadi dihitung satu) ditandai `selisih_jumlah` dengan alasan "tercatat dua kali".
- Hari kerja: Senin sampai Jumat; hari libur nasional belum dihitung (keputusan PM, asumsi sampai ada pemakaian nyata), dan itu tertulis di pengaturan.

Status gabungan satu pembayaran di daftar adalah yang terburuk dari dua tingkatnya, dengan urutan: `selisih_jumlah` / `tidak_dikenal` / `refund_chargeback` / `belum_dicairkan` / `cocok`. Setiap baris menyimpan alasan sebagai kode; kalimat satu baris dibuat di layar, bukan di basis data.

## Layar Studio

Nav: entri "Rekonsiliasi" di grup **Uang** (`src/lib/studio/nav.ts`), sesudah "Laporan", berikon dekoratif dengan kata; `when: reports` (izin lihat). Halaman `/studio/.../reconciliation`:

1. Kartu ringkas: "Cocok", "Belum cocok", "Nilai belum dicairkan" (rupiah). Rentang tanggal dan toko di atasnya. Teks di bawahnya jujur: "Dicocokkan dengan laporan pencairan Midtrans. Belum dicek ke rekening bank."
2. "Perlu perhatian": daftar dengan alasan satu kalimat ("Dicairkan Rp 98.000, seharusnya Rp 100.000" / "Belum dicairkan Midtrans, sudah 4 hari kerja"), tombol "Tandai sudah dijelaskan" (mencatat siapa dan kapan).
3. "Unggah berkas": satu blok Midtrans (laporan transaksi dan payout report), petunjuk di mana mengunduh dan mengekstrak 7zip, pemilih pemetaan kolom dengan pratinjau, hasil per baris (diterima, rusak, ganda dilewati). Tersembunyi untuk yang tak punya izin unggah. Di atasnya: "Data terakhir masuk: <tanggal>" dan pengingat bila tidak ada unggahan 7 hari (dihitung dari `recon_uploads.created_at`, tanpa pekerjaan terjadwal).
4. Kata sederhana, bukan istilah akuntansi: "uang masuk", "potongan", "belum dicairkan". Desain lengkap menunggu desainer (urutan serah 2); rencana ini hanya menetapkan data yang layar butuhkan.

Tingkat 1 tampil sejak bagian (a) tanpa unggahan; blok unggah menyusul di (b).

**Ringkasan harian** (bagian c): satu baris ketujuh bersyarat di `content.ts`, hanya bila ada settlement yang belum cocok: "Settlement belum cocok: 3, Rp 412.000." Tanpa selisih, baris itu tidak ada dan pesan tetap enam baris (R-REK-07). Ia ditaruh sebelum "Saran" dan jadi kandidat pangkas pertama di batas 1.024 karakter bersama tautan bila perlu; ia tidak menggeser enam baris yang ada. Fakta dari `facts.ts`, merchant seluruh toko. **Peringatan** (R-REK-08): selisih di atas ambang atau terlambat lewat ambang muncul sekali per kejadian (`recon_alerts` unik) sebagai baris di ringkasan harian; tidak ada pesan terpisah (keputusan PM).

## Izin peran

Dua izin baru di `src/server/staff/roles.ts`, sebagai tambahan, bukan menggantikan: `recon.read` (lihat Rekonsiliasi; peran dengan `report.read`: Owner dan admin merek melihat semua, manajer toko hanya baris pesanan tokonya dan statusnya, tanpa total tingkat merchant dan tanpa unggah), dan `recon.upload` (unggah dan hapus berkas, ubah pemetaan, tandai selesai; Owner saja secara bawaan, sempit karena laporan keuangan sensitif, R-REK-05). Cek di server function dan halaman (pola `payment.config`), 404 untuk yang tak punya. Nama izin final dikonfirmasi saat membangun.

## Keamanan

- **Validasi unggahan** di server: batas ukuran 5 MB (diterapkan pada aliran, bukan header), maksimal 50.000 baris, ekstensi `.csv` dan tipe teks, deteksi UTF-8 (BOM dibuang; encoding lain ditolak dengan pesan), penolakan byte NUL, panjang kolom dibatasi, penolakan sel yang mulai `=`, `+`, `-`, `@` hanya saat nanti diekspor (kita tidak mengekspor di fase ini; tetap dicatat). Pembatasan laju unggah per merchant.
- **Tanpa penyimpanan mentah**: berkas mentah tidak disimpan (keputusan PM), tidak sebagai blob dan tidak di disk; yang disimpan baris yang dinormalisasi dan `file_sha256` untuk mendeteksi unggah ulang. Pesan galat baris tidak memuat isi sel penuh. Log tidak pernah memuat isi baris atau header otorisasi.
- **Lingkup merchant**: setiap query memakai `merchant_id` dari sesi, tidak pernah dari parameter; `upload_id`/`match_key` dari klien diperiksa terhadap merchant sebelum dipakai.
- Rekonsiliasi hanya membaca tabel pesanan dan pembayaran; kode di `src/server/recon/` tidak memanggil fungsi tulis pesanan/pembayaran, dijaga uji (impor tidak boleh menyentuh modul tulis).
- Tidak ada ketergantungan ke SDK Midtrans; pembaca format settlement Midtrans ada di `src/server/payments/midtrans/`, mesin pencocokan netral.

## Units (urutan bagian PR)

Tiga bagian (di bawah batas 5; pecahan a sampai c setelah bank ditunda). Masing-masing satu PR ke `main`, dibuka berurutan, tidak ditumpuk (git.md P4). Perkiraan baris kode tanpa tes, tipe, dan docs: sekitar 1.750 total; bagian yang menyentuh migrasi tetap di bawah 1.500 (process.md).

1. **(a) Tingkat 1 dari data yang ada** (~600 baris). Migrasi `recon_matches`, `recon_resolutions`, `recon_settings`/`recon_late_rules` (nilai bawaan); `src/lib/recon/level1.ts` (murni); `src/server/recon/level1.ts` (baca `payments`, `webhook_events`, `refunds`, saring `is_test`); izin `recon.read`; halaman Rekonsiliasi dengan kartu ringkas dan daftar; entri nav. Uji: konversi rupiah dari `gross_amount`, status per kasus, pesanan uji tak masuk, isolasi merchant, DB nyata.
2. **(b) Unggah laporan transaksi dan payout report Midtrans** (~750 baris). Migrasi `recon_uploads`, `recon_settlement_lines`, `recon_column_maps`; pembaca CSV generik dan `parseRupiah`; pemetaan kolom dan pratinjau; layanan impor idempoten; pencocokan tingkat 2 (termasuk `belum_dicairkan`); `recon.upload`; layar pengaturan batas terlambat per metode. Uji: idempotensi berkas dan baris, baris rusak, biaya kosong bukan nol, selisih ditanam.
3. **(c) Ringkasan dan peringatan** (~400 baris). Baris ketujuh bersyarat di ringkasan harian; `recon_alerts` (satu baris per kejadian, supaya baris peringatan di ringkasan muncul sekali; tanpa pesan terpisah); kolom ambang di `recon_settings` dan layarnya. Uji: baris hanya saat ada, tetap enam baris tanpa selisih, 1.024 karakter, satu peringatan per kejadian, tick ulang tidak mengirim ganda.

Tiga bagian PR, sekitar 1.750 baris kode (tanpa tes, tipe, dan docs), masing-masing satu PR ke `main` berurutan; bagian yang menyentuh migrasi tetap di bawah 1.500 baris. Docs: ADR-089 di bagian (a) (diperbarui di tiap bagian bila rancangan berubah), ROADMAP bagian 7 dan GLOSSARY ("rekonsiliasi", "pencairan", "payout report").

## Definition of Done

- [ ] 100 persen pesanan online lunas (non-uji) pada rentang uji muncul dengan status tingkat 1 yang benar.
- [ ] Selisih tertanam (jumlah, belum dicairkan, ganda, tidak dikenal, refund) semuanya terdeteksi dengan status tepat.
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
- **Idempotensi**: berkas sama dua kali, berkas tumpang tindih, baris identik persis dianggap satu, dua baris berbeda untuk satu pembayaran tetap dua, dua unggahan bersamaan (kunci), penghitungan ulang pencocokan menghasilkan baris yang sama, peringatan sekali per kejadian.
- **Isolasi merchant**: dua merchant dengan `order_id`, jumlah, dan hash berkas yang sama tidak saling mencocokkan atau menolak; `upload_id` merchant lain ditolak.
- **DB nyata**: seluruh suite PostgreSQL, termasuk batas unik dan `CHECK`; guard diuji dengan merusaknya (hapus saringan `is_test`, hapus `merchant_id`, ubah `row_hash`).
- **Data selisih tertanam**: satu set berkas contoh (laporan transaksi dan payout report sintetis, atau berkas asli yang disamarkan bila sudah ada) dengan jumlah salah, belum dicairkan, baris ganda, tidak dikenal, refund.
- **Izin dan pengingat**: manajer toko melihat baris tokonya saja dan tanpa total merchant, tidak bisa mengunggah; pengingat 7 hari tanpa unggahan muncul dan hilang setelah unggahan.
- **Layar**: DOM (kata, `th scope`, ikon dekoratif, tombol tandai-selesai hanya untuk yang berizin), tangkapan layar lebar telepon.
- **Uji production** setelah merge dengan data nyata merchant uji; tidak ada uang sungguhan dipindahkan.

## Rollout

Migrasi aditif, jalan saat start (ADR-031), urutan berkas. Tanpa env baru. Fitur tersembunyi di balik izin baru yang hanya Owner punya secara bawaan; tidak ada perubahan untuk merchant yang belum membukanya. Rollback lewat revert PR; tabel tetap, kode lama mengabaikannya. Tanpa pekerjaan terjadwal baru di (a) dan (b); (c) memakai tick ringkasan harian yang ada.

## Keputusan PM ordering (3 Nov 2026) dan yang masih terbuka

Jawaban PM atas pertanyaan engineering (di `servana-fase2/02-rekonsiliasi-pembayaran.md`), sekarang keputusan:

1. **Bank dan satu mutasi untuk banyak settlement ditunda** (bagian "Ditunda").
2. **Pengunduhan**: Servana tidak mengunduh dari dashboard Midtrans. Orang berizin unggah (bawaan Owner) mengunduh, mengekstrak 7zip berpassword sendiri, lalu mengunggah. Studio menampilkan pengingat bila tidak ada unggahan 7 hari dan tanggal data terakhir yang masuk.
3. **Batas terlambat** per merchant dan per metode, bawaan H+3 hari kerja (pengaturan, bukan konstanta).
4. **Biaya hanya dari laporan Midtrans**; tidak ada tabel tarif MDR; kosong dan tertulis bila tidak ada; `payments.fee_amount` tidak dipakai sebagai MDR. Toleransi biaya Rp 0.
5. **QRIS Counter** ikut bila lewat Midtrans (laporan yang sama); QRIS statis atau EDC di luar Midtrans tidak ikut.
6. **Berkas mentah tidak disimpan.** Disimpan hanya baris ternormalisasi dan `file_sha256` untuk mendeteksi unggah ulang. Tidak ada kolom `raw_*`, tidak ada enkripsi berkas, tidak ada env baru.
7. **Peringatan**: selisih di atas Rp 50.000 atau terlambat lebih dari 5 hari kerja; hanya akhir pekan yang dikecualikan, hari libur nasional belum (pengaturan per merchant boleh diubah; asumsi sampai ada pemakaian nyata). Peringatan hanya sebagai baris di ringkasan harian, satu kali per kejadian; pesan terpisah ditinjau setelah ada pemakaian nyata.
8. **Manajer toko** melihat baris tokonya sendiri (pesanan dan statusnya), tidak mengunggah, tidak melihat total tingkat merchant. Owner melihat semua.
9. **Nama kolom tidak dikunci di kode**: pemetaan bisa diubah; kolom id atau tanggal transfer payout report adalah asumsi sampai ada berkas.

**Masih terbuka:**

1. **Berkas contoh asli** (laporan transaksi dan payout report Midtrans Nostro, data disamarkan) menunggu owner. Menentukan preset pemetaan dan apakah payout report memuat order id per transaksi (kunci tingkat 2).
2. **Excel**: PM menyebut "CSV atau Excel", sedangkan payout report Excel kedaluwarsa cepat dan rencana (b) hanya membaca CSV. Menambah `.xlsx` berarti dependensi baru; disarankan CSV dulu dan owner mengekspor CSV (dashboard menyediakan keduanya). Setuju?
3. **Jadwal pencairan per metode** dari PIC Midtrans Nostro: hanya mengisi bawaan pengaturan, tidak memblokir pembangunan.

## Ditunda (bukan dibuang)

Tahap berikutnya setelah QRIS lewat Midtrans jalan, atas keputusan owner 3 Nov 2026. Tidak dibangun sekarang; model data di atas sudah memberi tempat (`source` bebas diperluas, `level` 3 tidak ditutup `CHECK`).

- **Tingkat 3, settlement ke mutasi bank.** Unit: kelompok pencairan (baris tingkat 2 dengan tanggal settlement atau tanggal transfer yang sama; Midtrans mentransfer total per periode, jadi dicocokkan lewat jumlah bersih dan tanggal, bukan order id). Jendela tanggal dari tanggal pencairan sampai batas terlambat. Satu mutasi hanya untuk satu kelompok; kandidat sama-jumlah dipilih dengan urutan tetap. Status: `cocok`, `selisih_jumlah`, `belum_masuk_bank`, `tidak_dikenal` (kredit bank berpenanda Midtrans tanpa kelompok). Mutasi gabungan beberapa pencairan belum diputuskan.
- **Unggah CSV bank.** Tabel `recon_bank_accounts` (hanya empat digit terakhir rekening, tampil `••••1234`) dan `recon_bank_lines` (kredit saja, deskripsi disamarkan, `row_hash` dengan nomor kemunculan supaya dua mutasi kembar tetap dua baris), pembaca dan pemetaan kolom yang sama dengan Midtrans, preset dari satu berkas contoh. Bank pertama dan formatnya belum diketahui; tidak ada format bank yang dikarang. Perlu izin unggah yang sempit dan retensi berkas bank.
- **Payment gateway lain** (Xendit dan seterusnya) dan **settlement ojol**: baris laporan masuk ke `recon_settlement_lines` dengan `source` sendiri, pembaca dan pemetaan yang sama.
- Pertanyaan yang menunggu tahap ini: bank pertama dan contoh mutasi, mutasi gabungan, penyamaran deskripsi bank.


## Rencana review

Satu kali tinjau: (1) `payments.fee_amount` default 0 mudah dikira "tanpa biaya"; rencana melarang membacanya sebagai MDR (R-REK-10). (2) `row_hash` baris laporan memakai bidang yang dinormalisasi tanpa nomor baris, supaya unggahan tumpang tindih tidak ganda. (3) Mencocokkan tingkat 2 dari jumlah saja menimbulkan salah cocok; dibatasi ke kunci order id atau id transaksi. (4) Keputusan owner 3 Nov: tahap pertama hanya QRIS lewat Midtrans, bank ditunda; `source` dan `level` dibiarkan terbuka agar bank dan PG lain tidak mengubah model, dan status "belum masuk bank" menjadi "belum dicairkan" supaya layar tidak menjanjikan yang tidak diperiksa. (5) Penomoran: main sudah di 0107 dan PR terbuka mengambil sampai 0111, jadi nomor tidak dipilih di rencana ini (0112 atau lebih, diverifikasi ulang saat PR kode).
