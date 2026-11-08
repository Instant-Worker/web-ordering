# Servana Kasir, tampilan Counter web: KSR-01, 04, 05, 06, 07 (Refs #1144)

PR besar tunggal atas permintaan owner untuk putaran ini (8 Nov 2026), menggantikan aturan «PR kecil» di `docs/prd/servana-kasir.md` bagian 7 butir 7. Satu PR, satu tujuan: layar Counter web untuk Sunmi V2 dan T. Server KSR-04 dan KSR-07 sudah merge; PR ini tidak mengubah server, migrasi, atau kontrak API.

## Problem

Server sudah punya detak perangkat, tiket terlambat, klaim manual, saklar channel, stok, dan tutup sementara, tetapi layar Counter belum memakainya. Kasir tidak tahu ada tiket dapur yang tertahan 10 menit, tidak bisa mencetaknya sekaligus, tidak punya layar stok masuk dan keluar, dan tidak bisa menutup toko atau mematikan satu cara pesan dari kasir. Layar juga belum dirancang untuk dua perangkat Nostro: target sentuh 48 px, keranjang V2 yang kehabisan ruang, dan warna brand yang bisa membuat tombol tak terbaca.

## Research

- Cangkang Android adalah WebView tipis; semua layar ada di `src/components/counter` dan gayanya di `src/app/counter/counter.css`. Tata letak sudah dua mode: rail kiri di 900 px ke atas, bilah bawah di bawahnya (`counter.css`, blok `@media (max-width: 899px)`).
- Spooler (`src/lib/printing/spooler.ts`) mengklaim tiket tanpa field `manual`, jadi server menganggapnya aplikasi lama. Aturan server (`docs/COUNTER_API.md`, `print-jobs/:id/claim`): `manual:false` ditolak `late` untuk tiket terlambat, `manual:true` butuh `order.create` atau `order.kitchen`.
- `lateTickets` datang dari jawaban `POST devices/heartbeat` (tiap 30 detik) dan dari `GET print-jobs/late`; `GET print-jobs` memberi `late` per job.
- Stok: `GET stock`, `POST stock/movements` (`stock_in`, `stock_out`, `waste`, `adjustment`; alasan wajib kecuali masuk), `POST stock/counts`, `PATCH stock/:dishId` (`src/server/counter/stock.ts`, `commands.ts`). Jumlah ditulis sebagai string desimal sampai 3 angka.
- Toko dan channel: `PATCH store-config` (`isPaused`, `pausedUntil`) dan `PUT store-config/channels/:channel`, izin `store.write`, hanya online (`store-config.ts`, `commands.ts`). Mematikan channel menolak pesanan baru dari tamu dan dari kasir.
- PIN manajer (keputusan 24): mekanisme ADR-057 (`approvals.ts`) hanya menerima aksi `void`, `cancel`, dan `discount`. Perintah toko dan stok tidak menerima `approvalId`. **Hasil: PIN untuk tutup toko, matikan channel, buang, dan hitung ulang belum bisa dipasang di layar.** Layar memakai izin (`store.write`, `stock.manage`) sebagai gerbang, dan pasangan server (aksi persetujuan baru, `approvalId` di perintah, tes) menjadi unit tersendiri. Lihat Pertanyaan terbuka.
- Pesan untuk tamu yang sedang mengisi keranjang saat channel dimatikan: PRD hanya menyebutnya sebagai butir yang perlu diputuskan (keputusan 15, **[A]**), dan layarnya ada di Servana Order, bukan Counter. Tidak dikerjakan di PR ini.
- Desain: lembar «Counter» (42 frame) di Figcraft «Refactor UI Order». Tautannya hanya ada di `/mnt/project-files/servana-design/figcraft-tautan.md` dan ringkasannya di `servana-design/fase-berikutnya/README.md`; keduanya tidak ada di sesi engineering ini, jadi **pencocokan visual terhadap frame belum dilakukan**. Tata letak mengikuti isi PRD dan pola Counter yang ada; desainer perlu memeriksa tangkapan layar.
- Skill `ui-ux-pro-max` dan `no-ai-slop` tidak terpasang di sesi ini. Pedomannya dipenuhi dengan tangan: aturan `AGENTS.md` (motion, state), `docs/CONTENT_STANDARDS.md`, dan pengukuran di bawah.

## Principles that apply

`process.md` (gabungan: satu tujuan, diizinkan owner), `AGENTS.md` bagian motion dan state, `docs/prd/README.md` gerbang kesiapan UI, `docs/CONTENT_STANDARDS.md`, `testing.md`.

## Desain (Figcraft)

`{{FIG:Counter}}`, lembar «Counter», file «Refactor UI Order». Tangkapan layar hasil Playwright (V2 360x640 dan T 1280x800, tiga warna brand) ada di `docs/plans/assets/ksr-ui/`.

## Alur per persona (simulasi, belum diuji dengan pengguna)

- **Kasir jam sibuk (V2, satu tangan):** keranjang membuka lembar penuh; nama dan nomor pelanggan terlipat di balik tombol «Pelanggan», total dan Bayar menempel di bawah. Tiket terlambat: satu spanduk di semua layar, satu tombol lebar, satu pertanyaan.
- **Kasir tenang (T):** keranjang di kanan, semua kolom terbuka. Antrean cetak menandai tiap tiket terlambat dan punya tombol Cetak sendiri.
- **Manajer toko:** tab Kelola punya Toko (tutup sementara, cara pesan) dan Stok (masuk, keluar, buang, hitung ulang). Tab hanya ada bila memegang `store.write` atau `stock.manage`.
- **Dapur:** melihat spanduk terlambat dan angkanya; tombol cetak ada bila memegang `order.kitchen`.

## Kasus tepi

| Keadaan | Yang tampil |
| --- | --- |
| Tidak ada tiket terlambat | Tidak ada spanduk. |
| Tiket terlambat di perangkat lain atau station tanpa perangkat | Spanduk memakai hitungan server; pertanyaan cetak menyebut berapa yang tidak ikut dicetak dari sini. |
| Tanpa izin cetak | Hitungan tanpa tombol, dengan «Minta kasir atau dapur mencetaknya». |
| Printer sibuk atau mati saat «Cetak semua» | Tiket dicetak berurutan; yang belum kebagian diambil sinkron berikutnya, tetap sebagai permintaan orang. Printer mati: pesan printer yang sudah ada. |
| Tiket sudah dicetak perangkat lain | Klaim dijawab `printed`, dilewati. |
| Internet mati | Layar penuh «Internet mati» yang sudah ada; buka tutup toko dan saklar channel dinonaktifkan dengan keterangan. |
| Server menolak (belum bisa menerima bayar di kasir, dsb.) | Pesan server tampil sebagai pemberitahuan; saklar tidak berpindah. |
| Channel terakhir dimatikan | Lembar konfirmasi memperingatkan toko tidak menerima pesanan baru. |
| Stok keluar melebihi stok | Ditolak di layar sebelum dikirim: «Stok hanya N». |
| Dua ketukan berurutan | Satu `id` per percobaan, satu gerakan stok. |
| Brand terlalu terang, gelap, atau abu-abu tengah | Pasangan warna yang tidak mencapai 4,5:1 dibuang atau digelapkan; warna status tidak ikut brand. |
| Nomor HP salah di keranjang V2 | Kolom pelanggan terbuka sendiri supaya galatnya terbaca. |

## Units

1. **Brand dan nama (KSR-01):** `src/lib/counter/brand.ts` memeriksa kontras (pasangan isi dan teks, bayangan hover, teks merek di putih, aksen di bawah tinta); teks merek pada tautan dan titik status; nama «Servana Kasir» di layar, judul halaman, dan pemuatan. Tes: `tests/counter-client.test.ts`.
2. **Tata letak V2 dan T (KSR-01):** `--tap` 56 px; keranjang V2 bergulir utuh dengan judul dan total menempel; kolom pelanggan terlipat; baris Subtotal hanya bila berbeda dari Total. Ukur dengan `e2e/counter-ui`.
3. **Tiket terlambat (KSR-04):** `src/lib/counter/late.ts`, detak 30 detik dan `lateTickets` di `CounterProvider`, `LateBanner`, kolom terlambat di antrean cetak, status sambungan dan printer di Pengaturan, spooler memakai `manual` (otomatis `false`, ketukan orang `true`, tiket `late` dilewati sinkron otomatis). Tes: `tests/counter-late.test.ts`, `tests/counter-late-banner-dom.test.ts`, `tests/print-spooler.test.ts`.
4. **Suara (KSR-05):** nada «Servana» jadi bawaan, bunyi terlambat sekali per menit selama ada tiket terlambat, sakelar per perangkat. Perangkat yang sudah menyimpan pilihan nada tetap memakainya. Tes: `tests/counter-sounds.test.ts`.
5. **Stok (KSR-06):** `StockScreen`, `src/lib/counter/stock-input.ts`. Tes: `tests/counter-stock-input.test.ts`, `e2e/counter-ui`.
6. **Toko dan channel (KSR-07):** `StoreControls`, `src/lib/counter/store-controls.ts`, tab Kelola. Tes: sama.
7. **Dokumen:** kartu PRD, ROADMAP, ADR-110, manual `docs/manual/ordering/servana-kasir-tiket-stok-toko.md`.

## Definition of Done

- [x] Tiap layar V2 dan T tanpa luapan ke samping, target sentuh 56 px, kontras 4,5:1 (3:1 untuk teks besar), di tiga warna brand ekstrem (`e2e/counter-ui/kasir.spec.ts`, 22 uji hijau).
- [x] Tiket terlambat: spanduk, warna sendiri, bunyi, «Cetak semua yang terlambat» dengan pertanyaan berhitungan, klaim `manual:true`; spooler tidak mencetak tiket terlambat sendiri.
- [x] Status perangkat dan detak tampil di Pengaturan.
- [x] Suara Servana bawaan dan bunyi terlambat, dapat dimatikan per perangkat.
- [x] Stok masuk, keluar, buang, hitung ulang; stok tidak minus.
- [x] Buka tutup toko dan tiga saklar channel dengan konfirmasi.
- [ ] PIN manajer untuk tutup toko, matikan channel, buang, hitung ulang: belum ada mekanisme server (lihat Research).
- [ ] Pencocokan frame Figcraft dan uji di Sunmi V2 dan T asli: owner dan desainer.

## Verification

- `npx playwright test -c playwright.counter-ui.config.ts` (`npm run test:counter-ui`): 22 uji, dua viewport (V2 360x640 tegak, T 1280x800 mendatar), reduced motion menyala, API palsu di `e2e/counter-ui/fixtures.ts`. Tangkapan layar di `reports/counter-ui` (disalin ke `docs/plans/assets/ksr-ui/`).
- `npx vitest run` pada `tests/counter-*.test.ts`, `tests/print-spooler.test.ts`, `tests/motion-tokens.test.ts`, `tests/form-fields.test.ts`; `npx tsc --noEmit`; `npx eslint` pada berkas yang berubah.
- Emulasi viewport tidak menggantikan perangkat asli. Printer, laci kas, layar kedua, kecerahan, daya, dan detak dengan layar mati diuji owner di Sunmi.

## Rollout

Tanpa migrasi, tanpa variabel lingkungan, tanpa perubahan API. Rilis dengan merge ke `main` (ADR-032). Mundur: revert PR. Perangkat yang sudah memakai nada lain tidak berubah; perangkat tanpa pilihan tersimpan mendengar nada Servana. Aplikasi lama (cangkang) tetap bisa mencetak: klaim yang membawa `manual` dipahami server baru, dan tiket terlambat hanya bisa dicetak orang.

## Pertanyaan terbuka

1. PIN manajer (keputusan 24) untuk tutup toko, matikan channel, buang, dan hitung ulang butuh unit server: aksi persetujuan baru di `approvals.ts`, `approvalId` di `store.update`, `store.channel`, `stock.movement` (waste) dan `stock.count`, matriks izin, tes, lalu pemasangan di layar. Sampai itu ada, izin `store.write` dan `stock.manage` menjadi satu-satunya gerbang, dan semua aksi tetap tercatat dengan pelaku dan kode perangkat.
2. Mematikan channel bersifat tetap sampai dinyalakan lagi (server tidak punya «sampai tutup harian»). Keputusan 15 membiarkan pilihan ini terbuka.
3. Pesan untuk tamu yang sedang mengisi keranjang: Servana Order, perlu unit sendiri.
4. Layar pelanggan T (KSR-08), pemasangan dan cetak per perangkat (KSR-03, KSR-11), dan uji printer (KSR-10) dikerjakan pekerja lain.

## Cara mengukur

Dari telemetri yang ada: jumlah «Cetak semua yang terlambat» per minggu dan alarm terlambat per minggu (ukuran ADR-110); waktu dari alarm sampai tiket tercetak; jumlah gerakan stok per perangkat; jumlah tutup sementara dan saklar channel. Pertanyaan ke staf: apakah satu tangan cukup di V2 untuk jual dan bayar.

## Plan review

Satu putaran terhadap koherensi, kelayakan, dan aturan `CLAUDE.md`. Temuan: (1) PIN manajer tidak bisa dipasang karena tidak ada mekanisme server, jadi dicatat sebagai butir terbuka, bukan dipalsukan di klien; (2) spooler dan API cetak dipakai bersama KSR-03, jadi perubahannya dibatasi pada `manual` dan `late`, tanpa menyentuh konfigurasi printer lokal; (3) hitungan `lateTickets` se-toko dibandingkan dengan tiket milik perangkat ini, supaya pertanyaan cetak tidak menjanjikan yang tidak bisa dicetak dari sini.
