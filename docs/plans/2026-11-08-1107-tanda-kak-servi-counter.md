# Pesanan lewat chat Kak Servi, ROB-10 (#1107)

## Problem

Kasir tidak tahu apakah sebuah pesanan dibuat lewat chat Kak Servi atau langsung oleh tamu. `orders.robot_arm` tidak bisa menjawabnya: kolom itu terisi untuk semua tamu yang ikut pembagian acak (ROB-06a), termasuk lengan pembanding yang tidak pernah melihat chat. Kartu ROB-10 juga meminta «Panggil staf» menampilkan nomor meja dan pesan terakhir tamu; bagian itu dipisah (lihat Di luar PR ini).

## Research

- `orders.source` hanya `web`, `qr_table`, `whatsapp` (CHECK `orders_source_check`, migrasi 0129 dan 0130); mengubahnya menyentuh kontrak Counter. Kolom baru yang aditif lebih aman.
- Web: chat dan menu memakai satu keranjang (`KakServiChat.tsx`), jadi server tidak punya jejak bahwa chat dipakai. Pola yang sudah ada untuk hal serupa: `acceptedOffers` dan `armAssignmentId` di sessionStorage per slug (`src/lib/ordering/offer-memory.ts`), dikirim dari `sendOrder` dan di-parse di `parseGuestOrderInput`.
- WhatsApp: percakapan yang memakai suara Kak Servi (`voice.kakServi`, `robot.waEnabled`) sudah dikenal di `confirm()` (`wa/conversation.ts`) dan diteruskan ke `confirmWaDraft` untuk lengan acak; tanda ikut jalur itu.
- Counter membaca pesanan di `src/server/counter/orders.ts` (`getOrder` untuk rincian, `listOrders` lewat `orderRow` untuk daftar). Penambahan field opsional di JSON sudah pola kontrak (contoh `buzzerNumber`, «an addition to the contract, so an older Counter ignores it»).
- Cabang dan merchant: tanda berada di baris pesanan, jadi mengikuti skop `merchant_id` dan `store_id` yang sudah berlaku di kueri Counter.

## Principles that apply

`process.md`: jalur berisiko (migrasi), jadi kartu persetujuan owner di badan PR. `data-security.md` D2 (migrasi baru, bukan edit) dan D9 (migrasi tidak mengubah apa yang sudah dilihat; pesanan lama bernilai `false`, yaitu tanpa tanda). Gerbang kesiapan UI (`docs/prd/README.md`, owner 8 Nov 2026): bagian server dan tes jalan lebih dulu; UI menunggu papan Figcraft. `docs/CONTENT_STANDARDS.md` untuk teks. Konsistensi nama: field di kontrak Counter `viaKakServi`, kolom `via_robot`, istilah di layar «Kak Servi» (bukan «bot» atau «AI»).

## Perubahan arah (keputusan owner lewat PM, 8 Nov 2026)

Tanda «Dari Kak Servi» di Counter web (kartu, daftar, rincian) dan baris `DARI KAK SERVI` di tiket dapur sempat dibuat (#1141) lalu dicabut. Yang dipertahankan: kolom `orders.via_robot` dan pengisiannya (#1127), field `viaKakServi` di API Counter (aditif), dan hitungan «Pesanan lewat chat Kak Servi: N» di tab Hasil (`viaChat` di `src/server/robot/results.ts`; pesanan uji, batal, kedaluwarsa, dan menunggu bayar tidak dihitung; berskop `merchant_id`). Counter Android tidak perlu berubah. «Panggil staf dengan pesan terakhir» ditahan (#1126).

## Desain (Figcraft)

Tidak ada UI baru di layar kasir (lihat perubahan arah). Tab Hasil memakai halaman yang ada; satu baris teks biasa.

## Keputusan yang diambil

| Hal | Keputusan | Asumsi? |
| --- | --- | --- |
| Penyimpanan | Kolom `orders.via_robot boolean NOT NULL DEFAULT false`, migrasi 0161. Pesanan lama tanpa tanda. | Tidak |
| Arti tanda | Tamu menambahkan sesuatu ke keranjang lewat chat di tab ini (web), atau pesanan dibuat dari percakapan WhatsApp yang memakai Kak Servi. Menghapus item lagi tidak mencabut tanda. | Ya: «ada yang ditambah lewat chat» cukup sebagai label staf |
| Keaslian | Di web tanda adalah klaim peramban. Risikonya hanya label untuk staf: tanpa uang, akses, atau pembagian lengan (lengan dibaca dari penetapan server, bukan dari tanda). Laporan Hasil tidak memakainya. | Tidak |
| Isi tanda | Hanya boolean. Tanpa nomor telepon, tanpa teks tamu. | Tidak |
| Kontrak Counter | Field opsional `viaKakServi` di daftar dan rincian; Counter lama mengabaikannya. | Tidak |
| Pesanan uji | Mengikuti pesanan biasa; tidak ada perlakuan khusus. | Tidak |

## Units

1. **Migrasi 0161** dan `types.ts` (`via_robot: Generated<boolean>`). Perlu persetujuan owner.
2. **Server**: `GuestOrderInput.viaRobot` (hanya `true` persis yang diterima), ditulis saat insert `orders`; `confirmWaDraft` meneruskan `viaRobot` dari `voice.kakServi`. Tes: `tests/offer-attribution-parse.test.ts` (parse), `tests/offer-link.test.ts` (database: berlabel hanya bila lewat chat; lengan pembanding tanpa chat tidak berlabel).
3. **Web**: `markKakServiChat` dan `usedKakServi` di `offer-memory.ts`; chat menandai saat jumlah keranjang bertambah selama lembar terbuka; `sendOrder` mengirim `viaRobot`. Tes: `tests/offer-attribution-parse.test.ts` (per slug, tanpa penyimpanan tidak error).
4. **Kontrak Counter**: `viaKakServi` di `getOrder` dan `listOrders`.
5. **Hasil** (dipakai): `viaChat` di `loadResults` dan satu baris di tab Hasil. Tes: `tests/robot-results.test.ts` (CI). **UI dibatalkan 8 Nov 2026** (owner memutuskan tanda tidak ditampilkan di Counter, lihat KSR-00 dan ADR-110; field `viaKakServi` di API tetap).
6. **Dokumen**: kartu ROB-10, ROADMAP, halaman manual `docs/manual/ordering/tanda-kak-servi.md`, rencana ini.

## Di luar PR ini

- «Panggil staf menampilkan pesan terakhir tamu»: `table_service_requests` (migrasi 0028) tidak punya kolom teks, jadi butuh migrasi, aturan pemotongan, dan penyaringan data pribadi (nomor kartu, OTP, nomor telepon). Menjadi issue lanjutan (ROB-10b) dengan alur dan papan desainnya sendiri.

## Definition of Done

- [ ] Pesanan web yang dibuat setelah menambah item lewat chat punya `via_robot = true`; pesanan tanpa chat `false`; nilai selain `true` persis ditolak sebagai `false`.
- [ ] Pesanan dari percakapan WhatsApp dengan Kak Servi berlabel; tanpa Kak Servi tidak.
- [ ] Lengan pembanding tanpa chat tidak berlabel; lengan acak tidak berubah.
- [ ] Daftar dan rincian Counter memuat `viaKakServi`; Counter lama tetap jalan (field aditif).
- [ ] Pesanan lama `false`; tidak ada data pribadi di kolom.
- [ ] Tab Hasil menampilkan jumlah pesanan lewat chat untuk periode itu, hanya milik merchant itu, tanpa uji, batal, kedaluwarsa, menunggu bayar.
- [ ] Tidak ada tanda di Counter atau tiket dapur.

## Verification

`npx tsc --noEmit`, `npx eslint` pada berkas yang berubah, `npx vitest run tests/offer-attribution-parse.test.ts`; `TEST_DATABASE_URL=... npx vitest run tests/offer-link.test.ts` memerlukan basis data sekali pakai (dijalankan CI). Tidak ada pesan WhatsApp sungguhan.
