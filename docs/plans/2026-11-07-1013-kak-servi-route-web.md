# ROB-02b: route web Kak Servi memakai model sungguhan (#1013)

## Problem

Chat Kak Servi di QR order masih menjawab dari `sampleMatches` (data contoh). Owner memutuskan (7 Nov 2026): Kak Servi web memakai pembaca model sungguhan, hanya tambah, ubah jumlah, dan arahkan ke checkout yang ada, tanpa bayar atau konfirmasi di chat. Model dan kunci tidak pernah ke browser. Batas 30 pesan model per sesi (asumsi) dan per IP; kuota web terpisah dari WhatsApp dan dihitung per cabang; hanya cabang dengan `robot_store_settings.web_enabled`. Jalur ini menyentuh data dan biaya model, jadi rencana wajib (`process.md`).

## Research

- Pembaca: `src/server/ai/order-agent.ts` (`getOrderInterpreter`, `validateReading`) sudah menolak id di luar menu, qty bukan bilangan bulat, dan tebakan ukuran atau varian; hasilnya `Interpretation` (`src/server/robot/reading.ts`) dengan `unmatched` untuk pesanan sebagian. Route memakai pembaca ini apa adanya; tidak ada prompt baru.
- Menu dan harga: `loadCatalog` (`src/server/counter/catalog.ts`) menyatukan harga per kanal (`dishPrice`) dan ketersediaan (`isDishAvailable`); dipakai juga oleh pemesanan, jadi route web tidak punya aturan harga sendiri.
- Saklar: `isWebEnabled` (`src/server/robot/settings.ts`) bawaan mati; `wa_order_settings.ai_enabled` adalah saklar AI merchant; tanpa `AI_ORDER_MODEL` dan `ANTHROPIC_API_KEY`, `getOrderInterpreter` memberi null. Ketiganya harus lolos, jadi di produksi tamu tetap tanpa model sampai admin menyalakan.
- Kuota: `chargeAiReply` (`src/server/order/wa/quota.ts`) terikat ke baris pesan WhatsApp dan `wa_ai_quota`; web tidak punya baris pesan. Hitungan per cabang dan batas cabang sudah ada di `robot_quota_store` (kolom `channel` mengizinkan `web`, migrasi 0146). Yang belum ada: kolam web per merchant (ADR-107: terpisah, 5.000 bawaan).
- Batas laju: `consumeRate` (`src/server/limits.ts`) sudah dipakai route tamu (`orders/quote`); alamat dibaca lewat `clientIp`.
- Chat: `src/components/ordering/KakServiChat.tsx` (#982, #1008, #995) memegang keranjang lewat `useOrder`; `DishAddControl` membuka lembar kustomisasi untuk item dengan grup pilihan.
- Tes yang ada: `tests/kak-servi-chat-dom.test.ts`, `tests/wa-order-agent.test.ts`, `tests/robot-trial.test.ts`.

## Principles that apply

`CLAUDE.md`: harga dan ketersediaan divalidasi server dari DB; eligibilitas kustomisasi di server; semua kueri berlingkup `merchant_id` dan `store_id`; validasi di setiap batas; integer rupiah; tidak ada kunci ke browser. `data-security.md`: migrasi baru, tidak mengubah yang lama. `testing.md`: tes jalur uang dan data tertulis bersama kodenya. ADR-107.

## Desain (Figcraft)

Tidak ada layar baru. Teks balasan tetap dan catatan «Asisten AI sedang tidak menjawab» menggantikan «Jawaban contoh».

## Units

1. **Kolam kuota web** (`db/migrations/0149_robot_web_quota.sql`, `src/server/robot/web-quota.ts`): tabel `robot_web_quota` (merchant, bulan Jakarta, kuota 5.000, terpakai). `chargeWebReply` menaikkan kolam merchant dan hitungan cabang (`robot_quota_store`, channel `web`, batas cabang opsional) dalam satu transaksi dengan pernyataan bersyarat; cabang penuh membatalkan hitungan merchant; `refundWebReply` mengembalikan ke bulan penghitungan. Tes: `tests/kak-servi-web-chat.test.ts` (paralel tepat sejumlah kuota, ganti bulan, pengembalian satu kali).
2. **Batas laju** (`src/server/limits.ts`): `kak_servi_session` 30 per hari per sesi dan `kak_servi_ip` 120 per jam per alamat, keduanya asumsi. Hanya pesan model yang dihitung.
3. **Layanan** (`src/server/robot/web-chat.ts`): `answerWebChat` memeriksa urutan biaya: saklar (cabang, AI merchant, model terpasang), batas alamat, batas sesi, katalog, muat kuota, panggil pembaca; gagal memanggil mengembalikan kuota. `actionsFrom` mengubah bacaan menjadi aksi keranjang `add` / `set` / `choose` dengan nama dan harga dari katalog; grup pilihan atau opsi yang disebut tamu menjadi `choose` (lembar yang ada), tidak ditebak; qty di atas batas per item (`GUEST_MAX_QTY`) tidak dipangkas tetapi ditolak; item habis atau tidak dijual disebut namanya; `unmatched` diteruskan untuk pertanyaan susulan.
4. **Route** (`src/app/order/[tenantSlug]/kak-servi/route.ts`): POST JSON `{ text, channel }`; cabang dari cookie entri (bukan dari badan permintaan); cookie sesi acak HttpOnly; 429 dengan `scope` bila batas tercapai. Jawaban hanya berisi aksi bertipe, tanpa nama model, kunci, atau token.
5. **Chat** (`src/components/ordering/KakServiChat.tsx`, `src/lib/ordering/kak-servi-chat.ts`, `copy.ts`): kirim ke route; terapkan aksi ke keranjang yang sama; harga server berbeda dari harga halaman berarti tidak menambah dan meminta muat ulang; saklar mati, kuota habis, batas, atau gagal berarti pencarian menu tetap jalan dengan catatan. «Lanjut ke checkout» tidak berubah.
6. **Dokumen dan pembersihan**: kartu ROB-02 dan ROB-03 di PRD, ROADMAP, catatan di ADR-107; hapus `isCallStaffEnabled` (tidak dipakai kode produksi sejak #1011).

Tidak dikerjakan di PR ini (dicatat di PRD): tampilan dan reset kolam web di Studio dan admin Servana, tab Kuota untuk batas cabang web, perintah hapus lewat percakapan (pembaca bersama belum punya maksud «hapus»; hapus dan ubah jumlah lewat kontrol keranjang yang ada), tawaran di jalur model (ROB-05), pencatatan token per pesan web (ROB-06).

## Definition of Done

- [ ] Cabang tanpa saklar web, AI merchant mati, atau model belum terpasang: tidak ada panggilan model dan tidak ada kuota terpakai.
- [ ] Sesi ke-31 dan alamat ke-121 per jam ditolak tanpa panggilan model; sesi baru jalan lagi.
- [ ] Kuota cabang atau kolam web habis: tanpa model, cabang lain tidak terpengaruh, kuota WhatsApp tidak tersentuh; panggilan gagal mengembalikan kuota.
- [ ] Harga, nama, dan ketersediaan dari DB; dish merchant lain diabaikan; item dengan pilihan tidak ditambahkan sendiri; qty tepat; pesanan sebagian disertai pertanyaan.
- [ ] Respons dan kode browser tidak memuat kunci, nama model, atau import server AI.
- [ ] Lint, typecheck, dan tes terkait hijau; evaluasi 40 kalimat tidak berubah karena pembaca tidak disentuh.

## Verification

`npm run lint`, `npm run typecheck`, `TEST_DATABASE_URL=... npx vitest run tests/kak-servi-web-chat.test.ts tests/kak-servi-web-route.test.ts tests/kak-servi-chat-dom.test.ts tests/robot-settings.test.ts tests/wa-order-agent.test.ts tests/rate-limits.test.ts`.

## Rollout

Migrasi 0149 berjalan saat start (ADR-031), hanya membuat tabel. Tamu tetap tanpa model di produksi: `web_enabled` bawaan mati, dan `AI_ORDER_MODEL` / `ANTHROPIC_API_KEY` dipasang admin Servana hanya setelah QA dan Hermes mengevaluasi ulang 40 kalimat. Langkah manual: admin menyalakan saklar cabang di Studio. Rollback: revert PR; tabel baru tidak dipakai kode lama.

## Plan review

- **Koherensi.** Nomor HP tidak ikut route: model tidak pernah melihat nomor, dan penautan pesanan ke CRM tetap di checkout yang sudah ada. Keputusan owner 7 Nov (tanpa OTP) tidak butuh kode di route ini.
- **Kelayakan.** Cookie sesi bisa dibuang klien untuk mendapat sesi baru; karena itu ada batas alamat dan kuota cabang sebagai penahan kedua. Batas 30 dan 120 adalah asumsi yang diukur setelah live.
- **Aturan.** Kunci hanya di route handler server; kueri berlingkup `merchant_id` dan `store_id`; migrasi baru tanpa mengubah yang lama; tes untuk batas sesi, batas alamat, kuota habis, saklar mati, validasi harga dan ketersediaan, dan kebocoran kunci.
