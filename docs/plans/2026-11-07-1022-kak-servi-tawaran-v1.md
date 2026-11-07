# ROB-05a: mesin tawaran v1, inti server dan log (#1022)

## Problem

Tawaran di chat web Kak Servi masih dihitung di browser dari aturan pasangan menu saja (`nextOffer`), tanpa log di server, tanpa saklar per cara, dan tanpa data toko. ADR-107 meminta server menyusun kandidat, satu tawaran per giliran, dua per percakapan, berhenti setelah «tidak», dan tiap tawaran dicatat. Wawancara persona tidak dijalankan (owner, 7 Nov 2026); keputusan diambil dari `docs/prd/kak-servi-riset-benchmark.md` (R1 sampai R8). Jalur ini menulis data tamu (log) dan membaca data pesanan, jadi rencana wajib (`process.md`).

## Research

- Inti yang ada: `src/server/robot/offers.ts` (`chooseOffer`, aturan keras, `offerText`) dari ROB-02a, belum dipanggil siapa pun selain tes.
- Aturan pasangan: `listPairingRules` (`src/server/menu/highlights.ts`), kategori ke kategori per merchant.
- «Sering dipesan bareng»: `crm_item_affinities` (per merchant, 180 hari, `lift`, `confidence`) yang sudah dihitung untuk halaman Saran tambahan. Tabel ini tidak punya `store_id`; kandidat tetap disaring ke katalog cabang (`loadCatalog`) sehingga dish di luar cabang tidak pernah tampil.
- Konteks jam dan jenis pesanan: tidak ada tabel siap pakai. Dibaca langsung dari `orders` dan `order_items` cabang itu (lunas, bukan uji, tidak dibatalkan, 90 hari, jenis pesanan sama, jam setempat ±1, minimal 5 pesanan).
- Jadwal menu: `loadStoreSchedules` dan `localClock` (sama dengan `offScheduleLine` saat memesan).
- Pengaturan: `robot_settings.offer_level` (mati, halus, aktif) dan `robot_offer_excluded_categories` (migrasi 0145); nada dari `wa_order_settings.tone`.
- Chat: `KakServiChat.tsx` menghitung tawaran sinkron dari menu di browser dan mencatat ke PostHog (`order.kak_servi_offer`).

## Principles that apply

`CLAUDE.md`: harga dan ketersediaan dari DB, tidak ditebak; semua kueri berlingkup `merchant_id` dan `store_id`; validasi di setiap batas; integer rupiah. ADR-107 (aturan keras). `data-security.md`: migrasi baru, tidak ada nomor atau id sesi mentah di log. `testing.md`: tes jalur data bersama kodenya.

## Desain (Figcraft)

Kartu tawaran tidak berubah (frame ROB yang ada: «Tidak, terima kasih», «Tawaran ini tidak pas», baris alasan hanya untuk «sering dipesan bareng»). Studio: tab Aturan tawaran mendapat tiga kotak centang cara.

## Units

1. **Migrasi 0150** (`db/migrations/0150_robot_offers.sql`): kolom `robot_settings.offer_ways_off text[]` (cara yang dimatikan merchant, bawaan kosong) dan tabel `robot_offer_log` (`offer_id`, merchant, store, cara, dish, kanal `web` atau `wa`, `subject_hash` 64 heksa, peristiwa `shown`/`accepted`/`declined`/`not_fit`, harga, waktu; unik per `offer_id` dan peristiwa). Tanpa teks tamu (ROB-08 R4). Tipe diperbarui dengan `npm run db:types`.
2. **Inti** (`offers.ts`): `enabledWays` (mati: tidak ada; halus: pelengkap dan sering dipesan bareng; aktif: ditambah konteks; dikurangi cara yang dimatikan dan cara yang ditandai «tidak pas»), `complementCandidates`, `togetherCandidates`, `contextCandidates`, dan kategori yang dikecualikan sebagai aturan keras di `chooseOffer`. Pita urutan: aturan merchant, lalu data pesanan, lalu jam.
3. **Layanan** (`offer-service.ts`): `offerForWeb` keluar lebih awal bila tingkat mati, berhenti, batas dua, atau chat cabang mati; lalu memuat katalog, jadwal, aturan, pasangan, dan konteks; `chooseOffer`; mencatat `shown` dan mengembalikan teks templat per nada (id/en dari bahasa tamu, formal dari pengaturan). `recordOfferEvent` mencatat `accepted`/`declined`/`not_fit` hanya untuk sesi yang diperlihatkan tawaran itu; peristiwa yang sama dua kali tidak menambah baris. `subjectHash` = HMAC dengan kunci server, bukan id sesi mentah.
4. **Route** (`/order/<slug>/kak-servi/offer`, POST): cabang dari cookie entri, bukan dari badan; hanya id UUID dan cara yang dikenal diteruskan; batas laju `kak_servi_offer_session` (60 per hari) dan `kak_servi_offer_ip` (300 per jam). Cookie sesi dipakai bersama route pesan lewat `web-session.ts`.
5. **Chat**: setelah tamu menambah, chat meminta tawaran ke route, menaruh teks server, dan menjatuhkan tawaran bila menu halaman tidak menampilkan dish itu pada harga yang sama. Peristiwa «diterima» dicatat saat dish tawaran masuk keranjang, «Tidak», dan «Tidak pas» lewat route yang sama. «Tidak» yang diketik juga menghentikan tawaran (`declinesMore` pindah ke `src/lib/ordering/kak-servi-offer.ts`). Kode klien lama (`nextOffer`), teks `offerIntro`, dan peristiwa PostHog `order.kak_servi_offer` dihapus; log server menggantikannya.
6. **Studio**: tab Aturan tawaran mendapat kotak centang per cara dan keterangan tingkat yang diperbarui.

## Risks and rollback

- Tawaran di web kini mati sampai merchant menyalakan tingkat (bawaan ADR-107: mati). Tadinya pelengkap muncul tanpa pengaturan. Pemulihan: pilih «Halus» di tab Aturan tawaran.
- Kueri konteks membaca 90 hari pesanan satu cabang per tambah-ke-keranjang, hanya bila cara itu aktif dan tawaran belum mencapai batas. Belum diukur di data sebesar Nostro (asumsi); bila lambat, hitungan dipindah ke tabel yang dihitung berkala (kartu lanjutan).
- Klien tidak dipercaya: ia hanya bisa meminta lebih sedikit (berhenti, «tidak pas», daftar `shown` memperkecil kandidat). Id di luar katalog merchant dibuang.
- Migrasi hanya menambah; mundur = membuang kolom dan tabel baru tanpa efek pada pesanan.

## Tes

- `tests/robot-offers.test.ts`: aturan keras (satu per giliran, dua per percakapan, tidak setelah «tidak», tidak di checkout, habis, di luar jadwal, kategori dikecualikan, harga dari DB), `enabledWays`, urutan kandidat.
- `tests/robot-offer-service.test.ts` (PostgreSQL): tingkat mati, saklar cabang, teks per nada, batas, dish tidak dijual atau dikecualikan, pasangan dengan lift di bawah 1 diabaikan, merchant lain tidak bocor, konteks hanya dari pesanan lunas cabang itu (bukan uji, tidak dibatalkan, jenis pesanan dan jam sama, minimal 5), log tanpa id sesi mentah, peristiwa sekali per jenis dan hanya untuk sesinya.
- `tests/kak-servi-offer-route.test.ts`: cabang dari tautan, id dan cara disaring, 400/404/429.
- `tests/kak-servi-chat-dom.test.ts`: teks server dipakai, tawaran harga beda dijatuhkan, «diterima» sekali, «tidak» dan «tidak pas» tercatat dan menghentikan permintaan.
- `tests/robot-settings.test.ts`: `waysOff` tersimpan dan dibaca.

## Tidak dikerjakan

WhatsApp (tidak diubah di PR ini); paket hemat, naik ukuran, ambang hadiah, tanya jumlah orang, favorit dan menu baru untuk nomor terverifikasi (kartu ROB-05b sampai 05f di PRD); kalimat oleh model (ROB-07); pembagian acak dan laporan (ROB-06); tampilan log di Studio.
