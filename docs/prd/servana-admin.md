# PRD: Servana Admin, konsol platform baru

Status: **rencana, belum ada kode** (11 Nov 2026, ID ADM-00, #1199). Peminta: owner. Melanjutkan konsol platform yang ada (ADR-033, `/admin/platform`) dan melengkapi Servana Pay (`docs/prd/payment-service.md`, PAY-D15, ADR-113).

Desain UI: papan **ADM** di Figcraft https://figcraft.instantserver.dev/ (belum digambar; gerbang kesiapan di `docs/prd/README.md` berlaku sebelum UI ditulis).

## 1. Ringkasan

Staf keuangan Servana belum ada, dan komisi tiap merchant butuh tempat untuk diatur. Konsol platform hari ini hanya daftar merchant, buat merchant, orang, admin, dan log aktivitas. Rencana ini mendesain ulang konsol itu menjadi **Servana Admin**: dasbor Servana (jumlah merchant dan toko, order sekarang, payment aktif, payment terbanyak), pengaturan komisi per merchant, pembayaran lintas merchant, kesehatan gateway, tagihan, dan semua pengaturan platform, dengan peran platform yang terpisah (termasuk staf keuangan).

Bukan service baru: tetap bagian Studio (alamat tetap `/admin/platform`, owner 11 Nov 2026), memakai lapisan data `src/server/platform/` yang ada. Modul Keuangan merchant (ADR-113) dan Servana Admin sama-sama membaca dari Pay lewat API; tabel komisi `acct_*` dimiliki modul Keuangan.

## 2. Yang sudah ada (dibaca dari kode, 11 Nov 2026)

| Ada                                                                                                                                                | Lokasi                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Daftar merchant dengan hitungan toko, staf, hidangan, order 7 hari, penjualan 7 hari, order terakhir; filter status (aktif, ditangguhkan, ditutup) | `src/server/platform/merchants.ts`, `src/app/admin/(app)/platform/page.tsx` |
| Buat merchant (tautan undangan owner), tambah atau matikan toko, tangguhkan, tutup, aktifkan kembali dengan alasan                                 | `merchants/new`, `merchants/[slug]`                                         |
| Cari akun staf, nonaktifkan, keluarkan dari semua sesi, tautan reset kata sandi 24 jam                                                             | `people/page.tsx`, `src/server/platform/people.ts`                          |
| Admin platform: undang, cabut                                                                                                                      | `admins/page.tsx`                                                           |
| Log aktivitas platform                                                                                                                             | `activity/page.tsx`, `platform_audit_log`                                   |
| Masuk ke merchant lewat keanggotaan dukungan tersembunyi                                                                                           | `src/server/platform/support.ts`                                            |

Satu peran saja: siapa pun admin platform (`isPlatformAdmin`) lolos semua izin (`src/server/auth/policy.ts`). Itu harus berubah (bagian 5).

## 3. Persona (simulasi sampai diuji pengguna nyata)

- **Owner Servana**: melihat kesehatan bisnis sekilas, menyetujui tarif, menambah staf.
- **Staf keuangan Servana** (belum ada orangnya): mengatur komisi, menerbitkan tagihan, memeriksa selisih. Tidak perlu masuk ke menu merchant.
- **Dukungan Servana**: membantu merchant (masuk sebagai dukungan, reset akun), tidak boleh melihat uang.

## 4. Layar yang dibutuhkan

| ID     | Layar                            | Isi                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADM-01 | **Dasbor Servana**               | Kartu: jumlah merchant (aktif, ditangguhkan), jumlah toko (aktif), order berjalan sekarang, payment aktif sekarang (pending), pembayaran sukses hari ini dan 7 hari, nilai bruto, komisi bulan berjalan (bila perannya boleh). Daftar: merchant dengan order terbanyak, metode dan gateway terbanyak, payment bermasalah (gagal, batal otomatis, perlu ditinjau). Kondisi kosong, galat, dan data lambat dirancang di Figcraft. |
| ADM-02 | **Merchant** (daftar dan detail) | Daftar yang ada, ditambah kolom paket dan tarif komisi. Detail: toko, gateway aktif, tab **Komisi**: perjanjian berlaku, riwayat, usul perubahan (satu orang), persetujuan (orang lain), berlaku sejak tanggal, catatan dan berkas perjanjian. Tidak berlaku mundur (ADR-113).                                                                                                                                                  |
| ADM-03 | **Pembayaran** (lintas merchant) | Daftar payment langsung dari Pay dengan filter merchant, toko, gateway, metode, status; payment aktif sekarang; batal otomatis dan alasannya; refund menunggu. Hanya baca; tindakan uang dilakukan merchant atau lewat refund yang tercatat.                                                                                                                                                                                    |
| ADM-04 | **Kesehatan gateway**            | Per gateway: laju sukses, latensi, jumlah mismatch, status webhook, merchant yang terdampak. Sumber: Pay `/v1/admin/health`.                                                                                                                                                                                                                                                                                                    |
| ADM-05 | **Keuangan platform**            | Pernyataan bulanan per merchant, tagihan (draf, terbit, dibayar), selisih rekonsiliasi, ekspor. Aturan tagihan di bagian 6.                                                                                                                                                                                                                                                                                                     |
| ADM-06 | **Pengaturan platform**          | Komisi bawaan (2%), masa tenggang pembayaran (3 menit), batas waras tarif, masa simpan log event, kuota dan batas lain yang hari ini tersebar. Setiap perubahan tercatat.                                                                                                                                                                                                                                                       |
| ADM-07 | **Orang dan peran**              | Admin platform yang ada, ditambah peran (bagian 5) dan undangan staf keuangan. Perubahan peran tercatat.                                                                                                                                                                                                                                                                                                                        |
| ADM-08 | **Aktivitas**                    | Log yang ada, ditambah kejadian keuangan (tarif diusulkan, disetujui, tagihan terbit).                                                                                                                                                                                                                                                                                                                                          |

## 5. Peran platform (RBAC)

Hari ini satu peran lolos semua. Usulan: **peran tetap, bukan peran buatan sendiri** (pola kecil; peran merchant sudah bisa disesuaikan, platform tidak perlu), disimpan sebagai satu kolom pada akun (migrasi, butuh persetujuan owner) dengan peta izin di kode:

| Peran     | Izin                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`   | semuanya, termasuk menyetujui tarif dan mengelola orang                                                                                      |
| `admin`   | merchant, toko, orang, pengaturan non-uang, aktivitas; **tanpa** `platform.finance.*`                                                        |
| `finance` | `platform.finance.read`, `platform.finance.manage` (usul tarif, terbit tagihan), dasbor dan pembayaran hanya baca; **tanpa** mengelola orang |
| `support` | merchant dan toko (baca), masuk sebagai dukungan, reset akun; **tanpa** uang                                                                 |

Aturan: persetujuan tarif (`platform.finance.approve`) hanya `owner`, dan pengusul tidak boleh menyetujui usulannya sendiri (dua orang; owner sendirian di awal boleh menyetujui dengan catatan "satu orang" yang tercatat, karena staf keuangan belum ada). Izin `finance.*` merchant tidak ikut jalan pintas admin platform (ADR-113). Uji yang menggagalkan build memastikan setiap route Servana Admin dibuka dengan guard peran.

## 6. Tagihan dan pajak: praktik terbaik sementara (owner: dibahas belakangan)

Owner belum memutuskan pajak dan faktur. Yang dipakai dulu supaya tidak perlu dibongkar nanti:

1. **Dokumen bernama "Tagihan layanan"**, bukan faktur pajak. Tidak ada klaim pajak di dokumen sampai akuntan memutuskan.
2. **Jumlah disimpan tanpa pajak** (nilai komisi bersih) di `acct_*`, dengan kolom pajak terpisah yang kosong (`tax_rate_bps` null, `tax_amount` 0) dan siap diisi. Mengubahnya nanti cukup mengisi kolom, bukan mengubah data lama.
3. **Nomor urut tunggal** per tahun tanpa celah (mis. `INV-2026-000001`), tidak bisa diubah setelah terbit; koreksi lewat tagihan penyesuaian pada bulan berikut (bukan mengedit yang lama).
4. **Identitas penerbit** dari data perusahaan (PT. Sakina Sejahtera Sentosa, alamat), tanpa mencantumkan nomor pajak sampai diputuskan.
5. **Periode, waktu WIB, jumlah rupiah bulat**, rincian per pembayaran bisa diunduh sebagai lampiran, dan arsip tidak dihapus.
6. **Hitungan dibekukan** saat pernyataan bulan ditutup (ADR-113).

Yang ditunda ke akuntan: apakah PT ini dikenai PPN atas komisi, bentuk faktur pajak, dan cara menyimpan bukti potong.

## 7. Sumber data

- **Merchant, toko, order, staf:** database Order/Studio yang sudah ada (`src/server/platform/`), dengan agregat yang di-cache pendek agar dasbor tidak membebani kueri order.
- **Payment aktif, pembayaran, gateway, batal otomatis:** API admin Pay (`/v1/admin/stats`, `/v1/admin/health`, daftar payment lintas merchant) dan aliran event Pay untuk kartu "sekarang". Karena Pay belum ada, ADM-01 fase awal hanya menampilkan data Order dan merchant; kartu payment menyusul setelah PAY-04.
- **Komisi dan tagihan:** modul Keuangan (`acct_*`, PAY-11).

## 8. Fase dan kartu

| ID             | Isi                                                                                                           | Bergantung pada                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADM-01         | Dasbor Servana, fase 1: merchant, toko, order, penjualan (tanpa data Pay), dan penataan ulang navigasi konsol. **Dalam PR, 13 Nov 2026**: `/admin/platform` kini dasbor, daftar merchant pindah ke `/admin/platform/merchants`; banner gateway dan kartu payment menunggu Pay (ADM-03/04) | gerbang desain                                                                                                                                                              |
| ADM-07         | Peran platform tetap (migrasi, peta izin, pengecualian jalan pintas, uji guard). **Dalam PR, 13 Nov 2026** (plan `docs/plans/2026-11-13-adm-07-peran-platform.md`, migrasi 0175) | persetujuan owner untuk migrasi; sebaiknya mendarat bersamaan dengan migrasi `finance.*` PAY-11 karena keduanya mengubah `hasPermission` (saran review Hermes, 11 Nov 2026) |
| ADM-02         | Merchant: tab Komisi, usul dan persetujuan tarif                                                              | ADM-07; PAY-11                                                                                                                                                              |
| ADM-06         | Pengaturan platform (komisi bawaan 2%, masa tenggang 3 menit)                                                 | PAY-02                                                                                                                                                                      |
| ADM-03, ADM-04 | Pembayaran dan kesehatan gateway. **13 Nov 2026:** banner merah gateway di dasbor dan email ke `owner`/`finance` berjalan (PAY-07, sisi Order); daftar pembayaran lintas merchant dan halaman kesehatan lengkap belum | PAY-04, PAY-03                                                                                                                                                              |
| ADM-05         | Keuangan platform: pernyataan dan tagihan                                                                     | PAY-11                                                                                                                                                                      |
| ADM-08         | Aktivitas keuangan                                                                                            | ADM-02, ADM-05                                                                                                                                                              |

Urutan: ADM-07 dan ADM-01 bisa jalan lebih dulu (tidak menunggu Pay), lalu ADM-02 dan ADM-06, lalu yang bergantung pada Pay. Setiap PR kecil, ke `development` (P4, `docs/principles/git.md`), "Closes #N", ditugaskan ke `jamalbaharun-umk`.

## 9. Keputusan owner dan pertanyaan terbuka

Owner 11 Nov 2026: migrasi kolom peran (ADM-07) **disetujui**, dan rekomendasi untuk pertanyaan 1, 2, dan 5 diikuti: alamat tetap `/admin/platform`, owner menjalankan peran `finance` sendiri dengan catatan sampai ada staf keuangan, dukungan hanya melihat hitungan order (bukan nilai komisi). Pertanyaan 3 dan 4 tetap terbuka.

Owner 13 Nov 2026 (dibahas layar demi layar di thread Admin), semua berlaku:

- **Dasbor (ADM-01):** kartu merchant, toko, order berjalan, order dan penjualan hari ini dan 7 hari. Penjualan ditampilkan untuk semua order dibayar, dan satu angka terpisah khusus pembayaran online (dasar komisi). Fase 1 tanpa data Pay.
- **Peran (ADM-07):** empat peran tetap cukup. Hanya akun owner yang `owner`, admin platform lain menjadi `admin`. Satu orang satu peran; `owner` otomatis mencakup `finance`.
- **Status ADM-02 fase 1 (13 Nov 2026):** tab Komisi di detail merchant (hanya `owner` dan `finance`): tarif berlaku, riwayat, usul (`finance.manage`), persetujuan atau penolakan oleh orang lain (`finance.approve`, hanya owner), tanggal berlaku hari ini atau sesudahnya, tarif di atas batas atas ditolak, catatan perjanjian. Tabel `commission_agreements` (migrasi 0177). Tanpa perjanjian dipakai komisi standar dari Pengaturan. Berkas perjanjian menyusul bersama ADM-05 (butuh penyimpanan berkas).
- **Status ADM-05 fase 1 (13 Nov 2026):** layar Keuangan `/admin/platform/finance` (izin `finance.read`): pernyataan bulanan per merchant (bruto pembayaran online yang berhasil, dikurangi refund yang berhasil, komisi dengan tarif tiap hari), draf tagihan yang bisa dibuat ulang sampai terbit, lalu terbit, dibayar, atau batal; tabel `platform_invoices` (migrasi 0178). **Dikonfirmasi owner 13 Nov 2026:** refund yang berhasil mengurangi dasar komisi. Menyusul: email tagihan dan arsip di Studio, selisih rekonsiliasi, ekspor, nomor tagihan dan pajak (akuntan).
- **Status ADM-03 dan ADM-08 fase 1 (13 Nov 2026):** `/admin/platform/payments` (izin `payments.read`): 100 pembayaran online terbaru dari tabel `payments` Order, saring status dan merchant, jumlah yang sedang menunggu; hanya baca. Aktivitas bisa disaring «Hanya keuangan» (tarif, tagihan, pengaturan). Batas fase 1 untuk Keuangan: refund bulan tanpa penjualan tidak dibawa ke bulan berikutnya, jadi komisi penjualan bulan lalu tidak dikoreksi. Menyusul: alasan batal otomatis dan refund menunggu (butuh data Pay), halaman kesehatan gateway penuh (ADM-04), yang butuh laju sukses dan latensi dari Pay (`/v1/admin/health`); banner dasbor dan email sudah berjalan dari PAY-07.
- **Komisi (ADM-02):** bawaan 2%, bisa diubah per merchant lewat usul dan persetujuan. Dasar hitung (menutup pertanyaan 3): bruto pembayaran online yang sukses, tanpa refund, tanpa tunai atau kasir, biaya gateway tidak dikurangi, ditagih bulanan. Tarif hanya terlihat `owner` dan `finance`; `admin` dan `support` tidak. Batas atas 10% sebagai pengaman salah ketik, bisa diatur di pengaturan platform.
- **Biaya layanan hanya untuk toko (owner, 13 Nov 2026):** komisi dibebankan ke merchant dan dipotong dari bruto penjualan online mereka lewat tagihan bulanan. Tamu tidak pernah melihatnya: tidak di checkout, tidak di struk. Dasar: larangan surcharge BI (PBI 23/6/PBI/2021 pasal 52) dan gateway wajib menegakkannya; ringkasan dari berita dan artikel hukum, konfirmasi ke konsultan hukum PT. Merchant yang ingin tamu menanggung biaya mengatur harga atau service charge-nya sendiri; Servana tidak ikut mengaturnya. Rinciannya di ADR-114.
- **Pengaturan platform (ADM-06):** keuangan (komisi bawaan, batas atas, masa tenggang), kuota Kak Servi (bawaan per toko, dan bisa diubah per merchant oleh admin), batas promo WhatsApp harian, masa simpan log event Pay. Setiap pengaturan bisa disetel ulang ke nilai bawaan dan setiap perubahan tercatat. Bagian keuangan hanya `owner` dan `finance`.
  - **Status fase 1 (13 Nov 2026):** layar `/admin/platform/settings`, tabel `platform_settings` dengan riwayat, dan empat pengaturan: komisi standar, batas atas komisi (hanya owner; dipakai ADM-02), kuota awal AI WhatsApp dan AI web (dipakai langsung saat kuota merchant dibuat). Tersisa: batas promo WhatsApp harian, masa tenggang pembayaran, masa simpan log event Pay; ketiganya menunggu pembaca di kode masing-masing, supaya tidak ada pengaturan yang tidak berfungsi.
- **Keputusan owner 14 Nov 2026 (hasil QA konsol):** (1) owner boleh menyetujui usulan tarifnya sendiri; keputusannya diberi catatan «satu orang» di riwayat dan Aktivitas, dan baris perjanjian menyimpan penanda `self_decided` (migrasi 0186), peran lain tetap tidak boleh. (2) Tarif 0% diterima, dengan pertanyaan konfirmasi sebelum usulan dikirim. (3) `finance` membuka `/admin/platform/settings` dan hanya melihat bagian keuangan (komisi standar dan batas atas), tanpa bisa mengubah; kuota AI tidak tampil untuknya. (4) Aktivitas tidak menampilkan angka tarif atau nilai pengaturan komisi kepada peran tanpa `finance.read`.
- **Pembayaran dan kesehatan gateway (ADM-03, ADM-04):** hanya baca, untuk `owner`, `finance`, `admin`; `support` tidak. Gateway bermasalah memunculkan banner merah di dasbor dan email ke `owner` dan `finance`.
- **Keuangan (ADM-05):** tagihan terbit sebagai draf lebih dulu, `owner` atau `finance` yang menerbitkannya. Terkirim lewat email dengan tautan dan diarsipkan di Studio merchant. Pajak tetap menunggu akuntan (bagian 6).

1. ~~Alamat konsol~~: diputuskan tetap `/admin/platform`, isinya diganti (owner, 11 Nov 2026).
2. Siapa staf keuangan pertama dan kapan masuk? Sampai ada, owner menjalankan peran `finance` sendiri dengan catatan.
3. Dasar hitung komisi (pertanyaan 11 di PRD Pay) menentukan kolom `basis`.
4. Pajak dan faktur: dibahas belakangan (bagian 6).
5. Apakah staf dukungan boleh melihat angka penjualan merchant (bukan uang Servana)? Usulan: ya, hanya hitungan order, bukan nilai komisi.

## 10. Cara memperbarui

Perbarui kartu ADM-xx di sini, `docs/ROADMAP.md`, dan `docs/prd/README.md` bersama setiap PR dibuka, digabung, atau keputusan berubah.

Riwayat: 11 Nov 2026, rencana pertama (ADM-00), dari permintaan owner dan pembacaan konsol platform yang ada. 13 Nov 2026, keputusan tiap layar dari owner (bagian 9).
