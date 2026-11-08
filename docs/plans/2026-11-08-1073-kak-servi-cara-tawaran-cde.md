# ROB-05c/d/e: naik ukuran, pendorong ambang, tanya jumlah orang (#1073)

## Problem

Mesin tawaran Kak Servi (ROB-05a, ADR-107) baru punya tiga cara: pelengkap, sering dipesan bareng, konteks jam. Kartu ROB-05c, 05d dan 05e menambah tiga cara lagi, hanya untuk lengan penuh (ROB-06a): naik satu tingkat ukuran, dorongan ke ambang yang diatur merchant, dan satu pertanyaan jumlah orang. Jalur ini menulis log tamu dan satu migrasi, jadi rencana wajib (`process.md`).

## Research

- Inti: `src/server/robot/offers.ts` (`chooseOffer`, `enabledWays`, `offerText`), `offer-service.ts` (`offerForWeb`, `recordOfferEvent`), route `src/app/order/[tenantSlug]/kak-servi/offer/route.ts`, chat `src/components/ordering/KakServiChat.tsx`. Batas dua per percakapan dan satu per giliran sudah ada di `chooseOffer` dan dipakai bersama; thread Rekomendasi (ORD2-18) punya batas sendiri di keranjang (`src/server/crm/recommendations.ts`) dan tidak disentuh.
- Lengan: `src/server/robot/arms.ts`. `CORE_WAYS` hanya pelengkap, bareng, konteks, jadi cara baru otomatis hanya jalan di lengan penuh (diuji).
- Saklar: `robot_settings.offer_ways_off` (0150) sudah menerima nilai `upsize`, `threshold`, `headcount` di CHECK-nya. Log: `robot_offer_log` (0150), `way` sudah menerima ketiganya; `dish_id` masih NOT NULL dan `price_rupiah` perlu tetap diisi.
- Menu: `loadCatalog` (`src/server/counter/catalog.ts`) memuat grup dan opsi kustomisasi dengan `optionPrice` per cabang dan kanal. Tidak ada penanda "grup ukuran" di skema; satu-satunya petunjuk adalah nama grup (asumsi di bawah).
- Keranjang: `CartLine.selectedModifierOptions` memuat id grup dan opsi katalog; `updateLineChoices` dan `updateLineQuantity` di `OrderProvider` sudah menggabungkan baris kembar.
- Tes yang ada: `tests/robot-offers.test.ts`, `robot-offer-service.test.ts` (PostgreSQL), `kak-servi-offer-route.test.ts`, `kak-servi-chat-dom.test.ts`, `robot-settings.test.ts`, `robot-arms.test.ts`.

## Principles that apply

`CLAUDE.md`: harga dan ketersediaan dari DB, rupiah integer, semua kueri berlingkup `merchant_id` dan `store_id`, validasi di setiap batas, tes bersama kodenya. ADR-107: aturan keras (satu per giliran, dua per percakapan, tidak setelah «tidak», tidak di checkout, hanya menu yang tersedia, kategori dikecualikan, tidak ada janji di luar pengaturan). `data-security.md`: migrasi baru tanpa mengubah yang terapan, log tanpa id sesi mentah. `AGENTS.md`: motion dan state kartu tawaran. Teks tamu Indonesia, kata «toko» dilarang (cabang).

## Desain (Figcraft)

Kartu tawaran memakai pola kartu yang ada (nama menu, satu baris harga, tombol sama besar, «Tawaran ini tidak pas»). Kartu baru: naik ukuran (tombol «Ganti ke X»), tambah porsi (tombol «Tambah N»), dorongan ambang (teks dan «Lihat menu»), pertanyaan jumlah orang (grup tombol 1 sampai 5+ dan «Lewati»). Bila Figcraft belum punya frame untuk tiga kartu ini, itu catatan untuk thread Desain; pola, token motion dan ukuran sentuh 44 px mengikuti kartu 05a.

## Units

1. **Migrasi 0154** (`db/migrations/0154_robot_offer_ways_cde.sql`): `robot_settings.threshold_rupiah` (1.000 sampai 5.000.000) dan `threshold_reward` (1 sampai 60 huruf), keduanya terisi atau keduanya kosong; tiga cara baru dimatikan untuk baris merchant yang sudah ada (perilaku hari ini tidak berubah); `robot_offer_log.dish_id` boleh NULL; kolom `answer` (1 sampai 5). Hanya menambah. `npm run db:types`.
2. **Inti** (`offers.ts`): `OfferDetail` pada kandidat, `upsizeCandidates`, `thresholdCandidates`, `questionCandidates`, `portionCandidates`, `cartSubtotal`; `chooseOffer` memakai satu fungsi `eligible` (kandidat naik ukuran dan porsi mengubah baris di keranjang, dish lain tidak boleh sudah ada di keranjang; pertanyaan di luar batas dua); `enabledWays` menjalankan ketiga cara hanya di tingkat Aktif; templat per nada.
3. **Layanan** (`offer-service.ts`): `prepare` dipakai bersama `offerForWeb` dan `answerHeadcount`; riwayat sesi dari log (penawaran tanpa dish dihitung lewat nama cara; pertanyaan terpisah, sekali per percakapan); `answerHeadcount` mencatat jawaban sekali di baris pertanyaan dan mengusulkan porsi yang kurang lewat `chooseOffer`.
4. **Route**: `cartLines` (id dish, id opsi, jumlah 1 sampai 99) disaring; op `headcount` (id tawaran UUID, orang 1 sampai 5).
5. **Studio** (tab Aturan tawaran): tiga kotak centang cara, dua isian ambang dan hadiah dengan galat per kolom, keterangan tingkat. Hadiah ditulis merchant; tab menyatakan bahwa Kak Servi hanya menyebutnya dan pemberiannya diatur sendiri.
6. **Chat**: ask setelah render yang memuat baris baru (supaya jumlah dan opsi terbaca benar), pembacaan jawaban server terhadap menu dan keranjang halaman (harga selisih harus sama, kalau tidak dijatuhkan), kartu baru, keranjang berubah hanya pada tombol kartu dan dicatat «accepted».

## Asumsi

- **Grup ukuran atau tingkat.** Menu tidak punya penanda; grup dianggap ukuran bila namanya memuat kata ukuran, size, porsi, tingkat atau level, pilihannya wajib dan tunggal, dan langkah di atasnya lebih mahal. Grup tingkat pedas dengan selisih nol tidak ikut. Bila merchant memakai nama lain, cara ini tidak jalan (aman, bukan salah tawar). Penanda eksplisit di Studio adalah kartu lanjutan.
- **Subtotal untuk ambang.** Dihitung dari harga dish, opsi tingkat pertama dan jumlah di katalog; opsi bertingkat dalam dan promo tidak dihitung. Ini perkiraan untuk dorongan; checkout menghitung ulang pesanan sebenarnya.
- **Ambang dekat.** Selisih kurang dari 30 persen ambang (praktik terbaik; ganti setelah angka lengan pembanding ada).
- **Porsi.** Satu orang satu porsi: jumlah porsi di keranjang dibandingkan dengan jawaban, baris terbaru ditambah sampai paling banyak 4. Aturan sederhana ini diukur lewat log, bukan dianggap benar.
- **Tingkat Aktif.** Ketiga cara lebih menuntut tamu daripada pelengkap, jadi tingkat Halus tidak menjalankannya.

## Definition of Done

- [ ] Naik ukuran: tawaran satu langkah di atas pilihan tamu dengan selisih dari DB per cabang dan kanal; tidak untuk kategori dikecualikan, dish habis, langkah tidak tersedia; hormati batas per giliran dan per percakapan.
- [ ] Ambang: tidak ada tawaran tanpa ambang dan hadiah di pengaturan; hanya saat selisih kurang dari 30 persen dan keranjang belum melewati; bidang divalidasi.
- [ ] Jumlah orang: satu pertanyaan per percakapan, tombol 1 sampai 5+, keranjang tidak berubah tanpa tombol tamu, tidak menghalangi checkout.
- [ ] Tiap cara punya saklar dan baris log sendiri; data lama utuh; lengan inti dan pembanding tidak melihat cara baru.
- [ ] Tes: aturan keras, lengan, batas, skop merchant, teks per nada (tanpa «toko»).

## Verification

`npx tsc --noEmit`, `npx eslint` untuk berkas tersentuh, `TEST_DATABASE_URL=... npx vitest run` untuk `tests/robot-offers.test.ts`, `tests/robot-offer-ways.test.ts`, `tests/robot-offer-service.test.ts`, `tests/robot-settings.test.ts`, `tests/robot-arms.test.ts`, `tests/kak-servi-offer-route.test.ts`, `tests/kak-servi-chat-dom.test.ts`. Tangkapan layar 390 px dengan gerak dikurangi diminta QA (PR membahasnya).

## Rollout

Migrasi 0154 berjalan saat start (ADR-031), hanya menambah. Tidak ada variabel lingkungan baru. Merchant yang sudah menyimpan aturan tawaran tidak melihat perubahan sampai mencentang cara baru; merchant tanpa baris tetap mati sampai memilih tingkat. Mundur: revert PR; kolom dan baris log baru tidak mengganggu kode lama (`dish_id` NULL hanya ditulis oleh cara baru).
