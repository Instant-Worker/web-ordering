# Tanda «dari Kak Servi» di Counter dan tiket, ROB-10 (#1107)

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

## Tahap UI (setelah #1127 merge)

Papan Figcraft «ROB Tanda Counter», «ROB PANDUAN», dan «ROB TINJAUAN persona» sudah ada (laporan desain, `/mnt/project-files/servana-design/fase-berikutnya/README.md`, bagian «Kak Servi #1107 tanda di Counter»). Unit 5 dikerjakan di PR kedua:

- Komponen `ViaKakServiTag` di `OrdersScreen.tsx`, dipakai di kartu papan pesanan (`OrderBoard`), baris daftar, dan rincian. Teks «Dari Kak Servi» (bukan hanya warna), petunjuk sentuh «Tamu memesan lewat chat Kak Servi.», nama aksesibel kartu diawali «Dari Kak Servi».
- Tiket dapur: baris tebal `DARI KAK SERVI` di bawah nama tamu (`layout.ts`), field `viaKakServi` di dokumen cetak (opsional, tiket lama tanpa baris itu).
- Tab Hasil: «Pesanan lewat chat Kak Servi: N» untuk periode terpilih (7 hari, 30 hari, sejak peluncuran), tanpa pesanan uji, batal, dan menunggu bayar; skop `merchant_id`.
- Counter Android: perlu membaca `viaKakServi` dari daftar dan rincian pesanan dan menampilkan label yang sama; dicatat di badan PR.

Bagian «Panggil staf dengan pesan terakhir» di papan itu dipecah ke #1126 dan tidak ada di PR ini.

## Desain (Figcraft)

Papan untuk tanda di daftar pesanan Counter dan tiket dapur **belum ada** (20 frame ROB yang ada mencakup tombol, chat, dan menu Studio). Desainer perlu menambahkan satu frame «ROB Tanda Counter» berisi: tanda di baris daftar, tanda di rincian pesanan, tanda di tiket dapur (cetak dan layar), tampilan terang dan gelap, dan keadaan tanpa tanda. Tautan: `{{FIG:Kak Servi}}` (penanda; nilainya dari `/mnt/project-files/servana-design/figcraft-tautan.md`). Sampai papan itu ada, tidak ada UI yang ditulis (gerbang poin 5).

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
5. **UI (dibatalkan 8 Nov 2026: owner memutuskan tanda tidak ditampilkan di Counter, lihat KSR-00 dan ADR-110; field `viaKakServi` di API tetap)**: tanda di `OrderBoard`, rincian, dan tiket dapur; Counter Android membaca `viaKakServi`.
6. **Dokumen**: kartu ROB-10, ROADMAP, halaman manual `docs/manual/ordering/tanda-kak-servi.md`, rencana ini.

## Di luar PR ini

- «Panggil staf menampilkan pesan terakhir tamu»: `table_service_requests` (migrasi 0028) tidak punya kolom teks, jadi butuh migrasi, aturan pemotongan, dan penyaringan data pribadi (nomor kartu, OTP, nomor telepon). Menjadi issue lanjutan (ROB-10b) dengan alur dan papan desainnya sendiri.

## Definition of Done

- [ ] Pesanan web yang dibuat setelah menambah item lewat chat punya `via_robot = true`; pesanan tanpa chat `false`; nilai selain `true` persis ditolak sebagai `false`.
- [ ] Pesanan dari percakapan WhatsApp dengan Kak Servi berlabel; tanpa Kak Servi tidak.
- [ ] Lengan pembanding tanpa chat tidak berlabel; lengan acak tidak berubah.
- [ ] Daftar dan rincian Counter memuat `viaKakServi`; Counter lama tetap jalan (field aditif).
- [ ] Pesanan lama `false`; tidak ada data pribadi di kolom.
- [ ] UI memenuhi gerbang kesiapan sebelum ditulis: alur persona, kasus tepi, aksesibilitas, panduan, papan Figcraft.

## Verification

`npx tsc --noEmit`, `npx eslint` pada berkas yang berubah, `npx vitest run tests/offer-attribution-parse.test.ts`; `TEST_DATABASE_URL=... npx vitest run tests/offer-link.test.ts` memerlukan basis data sekali pakai (dijalankan CI). Tidak ada pesan WhatsApp sungguhan.
