# Chip cepat dari menu terlaris di Kak Servi (#1108)

## Problem

Tamu yang mengetik singkat ("teh", "nasgor") sering mendapat balasan `unclear`. Bagian ini memberi tamu jalan lain: tiga chip berisi menu yang benar-benar paling banyak dipesan di cabang itu, satu ketuk membuka kartu menunya. Sinonim (tabel `dish_synonyms`) ada di PR #1124; isian sinonim di Studio menunggu tabel itu merge.

## Research

- Baris chip sudah ada: `KakServiChat.tsx` (blok `kak-servi__chips`), isinya satu chip «Menu favorit» dari `featuredMenuItemIds`, pilihan merchant, bukan data penjualan.
- Tidak ada kueri menu terlaris di `src/server/robot/`. `src/server/crm/recommendations.ts:249` memakai filter status `NOT IN ('cancelled','expired','pending_payment')`; kueri baru memakai filter yang sama ditambah `payment_status = 'paid'` dan `is_test = false`.
- `loadMenuSnapshot` (`src/server/order/menu.ts`) adalah satu-satunya tempat menu cabang dirakit untuk halaman tamu; `MenuSnapshot` sampai ke chat lewat prop `menu`.
- `src/server/order` adalah jalur berisiko (uang dan pesanan), jadi rencana ini wajib. Perubahannya hanya membaca; tidak ada harga atau status pesanan yang diubah.

## Principles that apply

`CLAUDE.md`: kueri berskop `merchant_id` dan `store_id`; tanpa klaim menu baru. `docs/CONTENT_STANDARDS.md`: teks Indonesia sehari-hari, tanpa klaim yang tidak didukung data. `testing.md`: tes ikut. AGENTS.md: gerak dan keadaan (chip memakai animasi `nudge-in` yang sudah ada, tanpa durasi baru).

## Desain (Figcraft)

Papan «Kak Servi #1108 sinonim dan chip cepat» di `servana-design/fase-berikutnya/README.md`, frame pendukung «ROB PANDUAN» dan «ROB TINJAUAN persona» (FigCraft Refactor UI Order, y=42000 ke bawah). Tautan berisi token dan hanya ada di `/mnt/project-files/servana-design/figcraft-tautan.md`. Persona di papan adalah simulasi desainer, bukan uji pengguna.

## Alur per persona

- **Tamu yang mengetik singkat:** membuka chat, melihat «Menu favorit» (bila merchant mengisinya) dan sampai tiga chip menu terlaris, mengetuk satu, dan mendapat kartu menu dengan tombol Tambah atau Pilih. Tidak ada panggilan model, tidak ada kuota terpakai.
- **Tamu yang mengetik sendiri:** tidak berubah.
- **Pemilik:** tidak melihat apa pun di bagian ini; sinonim di Studio menyusul setelah #1124.

## Kasus tepi

- Cabang tanpa data (kurang dari 3 pesanan lunas untuk menu itu dalam 30 hari): chip tidak tampil, baris chip tetap berisi «Menu favorit» bila ada.
- Menu terlaris sedang tidak tersedia atau tidak ada di menu kanal itu: dilewati, menu berikutnya naik (kueri mengambil enam, chip menampilkan tiga).
- Pesanan uji, dibatalkan, kedaluwarsa, belum dibayar, dan baris yang dibatalkan: tidak dihitung. Anak opsi (pilihan kustomisasi) tidak dihitung sebagai menu.
- Dua cabang satu merchant: tiap cabang menghitung penjualannya sendiri.
- Nama menu panjang: chip membungkus ke baris berikutnya (`flex-wrap`), target sentuh tetap 44 px.

## Units

1. **Kueri terlaris:** `src/server/robot/top-sellers.ts` (`topSellerDishIds`), dipakai `loadMenuSnapshot` untuk mengisi `MenuSnapshot.topSellerItemIds`. Tes: `tests/robot-top-sellers.test.ts` (database, jalan dengan `TEST_DATABASE_URL`).
2. **Chip:** `src/lib/ordering/quick-chips.ts` (`quickChipItems`) dan baris chip di `KakServiChat.tsx`; teks id dan en di `copy.ts`. Tes: `tests/quick-chips.test.ts`.
3. **Panduan dan kartu:** `docs/manual/ordering/kak-servi-chip-cepat.md`, kartu ROB-11 di `docs/prd/servana-robot.md`, satu baris ROADMAP.

## Definition of Done

- [ ] Chip hanya berisi menu dari penjualan nyata cabang itu; tanpa data, tidak ada chip.
- [ ] Menu yang tidak tersedia tidak jadi chip.
- [ ] Setiap chip punya nama yang terbaca pembaca layar (nama menu), grup chip diberi nama «Pesan cepat», fokus terlihat, target sentuh 44 px, urutan Tab mengikuti urutan visual.
- [ ] Mengetuk chip menaruh kartu menu di percakapan; menambah ke keranjang tetap lewat tombol di kartu (tamu menekan sendiri).
- [ ] Kueri berskop `merchant_id` dan `store_id`.
- [ ] Tes di atas ada dan lulus.

## Verification

`npx tsc --noEmit`, `npx eslint` pada berkas yang berubah, `vitest run tests/quick-chips.test.ts tests/kak-servi-chat-dom.test.ts`, dan `tests/robot-top-sellers.test.ts` dengan `TEST_DATABASE_URL`. Periksa di 390 px, dengan dan tanpa reduced motion (chip memakai `nudge-in`, yang dimatikan reduced motion oleh `motion.css`).

## Cara mengukur kemudahan

- Persentase balasan `unclear` pada kalimat satu sampai dua kata sebelum dan sesudah chip dan sinonim (gabungan dengan #1124), dari log guard dan panel Hasil.
- Berapa persen sesi yang membuka kartu dari chip dan lalu menambah ke keranjang. Ambang diusulkan, diuji saat ada pengguna nyata.

## Rollout

Tanpa migrasi. Tanpa env baru. Rollback dengan revert PR. Satu kueri tambahan per muat menu (agregasi 30 hari satu cabang, memakai indeks `orders` yang ada).

## Plan review

Satu lintasan. Temuan: kueri awal membatasi tiga, padahal menu terlaris yang habis akan membuat chip kurang; diubah menjadi enam dan dipotong tiga di klien. Temuan: menghitung baris anak opsi akan memunculkan "Telur" sebagai menu; kueri hanya memakai baris tanpa induk.
