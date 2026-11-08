# ROB-05b: paket hemat buatan merchant (#1086)

## Problem

Mesin tawaran Kak Servi (ROB-05a, ADR-107) punya enam cara. Kartu ROB-05b menambah cara ke-7: paket hemat yang disusun merchant. Jalur ini menulis tabel baru dan menyentuh keranjang tamu, jadi rencana wajib (`process.md`).

## Research

- Inti: `src/server/robot/offers.ts` (`chooseOffer`, `eligible`, `offerText`), `offer-service.ts` (`prepare`, `offerForWeb`, `actionOf`), route `src/app/order/[tenantSlug]/kak-servi/offer/route.ts`, chat `src/components/ordering/KakServiChat.tsx`. Pola cara baru ada di rencana `docs/plans/2026-11-08-1073-kak-servi-cara-tawaran-cde.md`.
- Saklar dan log sudah menerima nilai `bundle`: `robot_settings.offer_ways_off` dan `robot_offer_log.way` (migrasi 0150). `CORE_WAYS` (`arms.ts`) tidak memuat `bundle`, jadi cara ini otomatis hanya jalan di lengan penuh.
- Menu: glosarium menyebut dish bisa berupa paket (bundle). Menu belum punya penanda "ini paket" atau daftar isi paket; aturan CRM «Saran tambahan» punya jenis «Paket hemat» tetapi hanya label untuk satu menu dengan harga spesial, tanpa susunan.
- Harga: `dishPrice` per kanal dari `loadCatalog`. Keranjang: `findPlainLine` di `src/lib/ordering/cart.ts` (baris tanpa pilihan dan tanpa catatan).
- Chat meminta tawaran hanya setelah item sheet (`added`); tambah cepat menu tanpa pilihan lewat `DishAddControl` tidak memintanya. Bagian paket kebanyakan menu tanpa pilihan.
- Tes yang ada: `tests/robot-offers.test.ts`, `robot-offer-ways.test.ts` (PostgreSQL), `kak-servi-chat-dom.test.ts`, `robot-arms.test.ts`.

## Principles that apply

`CLAUDE.md`: harga dari DB, rupiah integer, kueri berskop `merchant_id` dan `store_id`, validasi di batas, migrasi baru tanpa mengubah yang terapan. ADR-107: satu tawaran per giliran, dua per percakapan, tidak setelah «tidak», hanya menu yang tersedia, kategori dikecualikan, promo hanya dengan izin CRM. `AGENTS.md`: kartu tawaran memakai pola kartu yang ada dan token motion yang sama. Teks Indonesia, tanpa kata «toko».

## Desain

Kartu paket memakai pola kartu naik ukuran: nama paket, satu baris «Hemat Rp X», tombol «Jadikan paket» dan «Tidak, terima kasih», «Tawaran ini tidak pas». Tidak ada frame baru; catatan untuk thread Desain bila Figcraft ingin yang khusus.

## Keputusan

- **Bentuk paket.** Satu item menu yang dijual (harganya sendiri di menu) dan 2 sampai 4 item yang diganti. Susunan disimpan di `robot_bundles` dan `robot_bundle_items`; harga paket tidak disimpan, jadi tidak bisa menyimpang dari menu. Paling banyak 20 paket per merchant.
- **Bukan promo.** Paket dijual dengan harga menunya, jadi `promo` kosong dan izin promo CRM tidak dipakai. Diskon di luar harga menu tidak ada di sini.
- **Kapan muncul.** Keranjang memuat setiap item yang diganti sebagai baris polos (tanpa pilihan, tanpa catatan) dan harga paket di kanal tamu lebih murah dari jumlah harga item. Hemat dihitung dari katalog. Paket dengan grup pilihan tidak ditawarkan (ditambahkan dengan satu tekan). Paket yang sudah di keranjang, sudah ditampilkan, di kategori dikecualikan, habis, atau di luar jadwal tidak ditawarkan (aturan keras yang sama dengan menu lain). Beberapa paket: hemat terbesar lebih dulu.
- **Aksi.** Tombol mengganti satu porsi tiap item dengan satu paket; keranjang tidak berubah sebelum tombol. Halaman memeriksa ulang: semua item masih baris polos, paket tanpa pilihan, dan selisih harga di menu halaman sama dengan angka server, kalau tidak kartu dibuang.
- **Pemicu chat.** Chat meminta tawaran juga setelah «Tambah» pada menu tanpa pilihan (satu panggilan balik opsional di `DishAddControl`); sebelumnya hanya setelah item sheet, sehingga paket dua menu polos tidak pernah muncul. Batas dua per percakapan dan satu per giliran tidak berubah.
- **Tingkat dan saklar.** Hanya tingkat Aktif, hanya lengan penuh, saklar `bundle` sendiri. Migrasi mematikan cara ini untuk baris `robot_settings` yang sudah ada (pola 0154).

## Units

1. **Migrasi 0156** (`db/migrations/0156_robot_bundles.sql`): tabel `robot_bundles`, `robot_bundle_items`; matikan `bundle` untuk baris yang sudah ada. `npm run db:types`.
2. **Server** (`src/server/robot/bundles.ts`): `listBundles`, `saveBundle` (validasi 2 sampai 4 item berbeda, item aktif milik merchant, paket bukan bagian sendiri, batas 20, transaksi), `deleteBundle`.
3. **Inti** (`offers.ts`): `bundleCandidates`, detail `bundle`, peringkat setelah pelengkap dan sebelum naik ukuran, templat tiga nada; `bundle` ke `WAYS_BY_LEVEL.active`. `offer-service.ts` memuat paket hanya bila cara aktif; `actionOf`.
4. **Studio** (tab Aturan tawaran): kotak centang cara «Paket hemat» dan bagian Paket hemat (daftar, tambah, hapus). Izin `wa_order.manage` dan akses semua cabang seperti bagian lain.
5. **Chat**: `readOffer` memeriksa ulang, `takeOffer` menukar, kartu, teks `offerBundle`, `offerBundleFor` (id dan en), pemicu setelah «Tambah».
6. **Tes**: unit (`robot-offers.test.ts`), PostgreSQL (`tests/robot-bundles.test.ts`), DOM chat (`kak-servi-chat-dom.test.ts`).

## Asumsi

- Bagian paket yang punya pilihan (ukuran dan sebagainya) tidak ikut: menukarnya menghilangkan pilihan tamu. Tawaran tidak muncul untuk baris seperti itu (aman, bukan salah tawar).
- Satu porsi tiap item membentuk satu paket. Keranjang dengan jumlah lebih besar ditawari sekali; setelah ditukar, sisa porsi bisa memicu tawaran paket lain hanya bila paket itu belum pernah ditampilkan, jadi tidak berulang.
- Paket ditandai oleh merchant, bukan ditebak dari nama.

## Definition of Done

- [ ] Merchant membuat dan menghapus paket di Studio; galat per kolom bahasa Indonesia.
- [ ] Tawaran muncul hanya saat semua item ada sebagai baris polos dan hemat lebih dari nol, dengan angka dari DB per cabang dan kanal.
- [ ] Keranjang berubah hanya pada tombol; ditolak bila halaman melihat harga berbeda.
- [ ] Hanya tingkat Aktif dan lengan penuh; saklar dan log sendiri; data merchant lain tidak terbaca.
- [ ] Tes unit, PostgreSQL dan DOM lulus; `tsc` dan `eslint` bersih.

## Verification

`npx tsc --noEmit`, `npx eslint` untuk berkas tersentuh, `TEST_DATABASE_URL=... npx vitest run tests/robot-offers.test.ts tests/robot-bundles.test.ts tests/robot-offer-ways.test.ts tests/robot-offer-service.test.ts tests/robot-settings.test.ts tests/robot-arms.test.ts tests/kak-servi-offer-route.test.ts tests/kak-servi-chat-dom.test.ts tests/form-fields.test.ts`. Tangkapan layar 390 px kartu paket dan bagian Studio diminta QA.

## Rollout

Migrasi 0156 berjalan saat start (ADR-031), hanya menambah. Tidak ada variabel lingkungan baru. Merchant yang sudah menyimpan aturan tawaran tidak melihat cara baru sampai mencentangnya; tanpa paket yang dibuat, tidak ada tawaran paket. Mundur: revert PR; tabel baru tidak mengganggu kode lama.
