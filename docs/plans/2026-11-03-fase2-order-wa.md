# Order lewat WhatsApp dengan agen AI: draf pesanan, validasi server, handoff staf, kuota, dan nomor per merchant (Refs #745)

Dasar: spek PM ordering `servana-fase2/01-order-whatsapp-agen-ai.md` (R-WA-01 sampai R-WA-18, tujuh kriteria terima), jawaban PM ordering `servana-fase2/03-jawaban-pm-untuk-qa.md` (Q-ORD-01 sampai Q-ORD-38), kajian `servana-integrasi/03-openwa-banyak-sesi.md`, teks dari desain `servana-design/pesan/teks-balasan-wa.md` (f2-order-1 sampai f2-order-4), rencana CRM lewat WhatsApp `docs/plans/2026-11-03-fase2-crm-wa.md` (PR #760, cabang `docs/fase2-crm-wa-plan`) dan keputusan owner 3 Nov 2026 di bawah. Rencana ini tidak menulis ulang spek; ia menetapkan bagaimana engineering membangunnya. Kode: bagian (a) sudah merge (PR #807, Refs #764); bagian (b) ada di PR #827; bagian c sampai e belum. ADR: **ADR-090**.

**Nomor yang dipakai (dicek 3 Nov 2026 di `origin/main`, PR #758, #760, #761 yang sudah merge, PR terbuka #778 dan #790, dan semua cabang `feat/fase2-*`).** Saat rencana ini ditulis `origin/main` (18073b37) berhenti di migrasi 0111 dan ADR-088; per 3 Nov 2026 main ada di migrasi 0118 dan ADR-092. #758 membawa 0112 dan ADR-089, `feat/fase2-rekonsiliasi-b` menambah 0113, #761 membawa 0114, 0115 dan ADR-091; CRM lewat WhatsApp memakai 0114, 0115 (#761), 0116 (#765), 0117, 0118 (#769), 0119 (#790), dan mencadangkan 0120 sampai 0124. ADR-090 dicadangkan untuk pekerjaan ini dan sudah masuk main lewat #763. Rencana ini memakai **ADR-090** dan migrasi **0129 ke atas** (indikatif; keputusan 3 Nov 2026: 0120 sampai 0124 dicadangkan untuk CRM lewat WhatsApp bagian d dan e, 0128 sudah dipakai #778). Tidak ada issue untuk order WhatsApp; PR ini mengacu #745 karena router-nya dipakai bersama. Tiap PR kode memeriksa ulang `origin/main` dan PR terbuka sebelum memilih nomor. Ketiga ADR menambah baris di ujung `docs/DECISIONS.md`, jadi PR yang masuk belakangan akan konflik di sana; selesaikan dengan menyimpan kedua entri.

## Problem

Tamu yang lebih nyaman memakai WhatsApp belum bisa memesan dari obrolan. Setelah ini tamu menulis "PESAN <kode toko>" ke nomor Servana, menyebut pesanannya dengan kalimat bebas, membalas BENAR pada ringkasan, lalu membayar di kasir (jalur utama) atau lewat tautan (jalur kedua, sandbox saja). Pesanan masuk Counter seperti pesanan web dan baru ke ESB setelah lunas penuh. Yang dilihat staf: kartu "Tamu minta staf" di Hari ini, sisa kuota balasan AI, dan pengaturan WhatsApp di Studio. Yang dilihat admin Servana: tombol reset kuota. Selesai bila tujuh kriteria terima spek lulus dan semua keputusan di bawah terpenuhi.

## Keputusan owner yang berlaku

Dari owner dan PM, 3 Nov 2026 dan sebelumnya. Rencana ini tidak membukanya lagi.

| # | Keputusan | Sumber |
|---|---|---|
| K1 | Bayar di kasir (`pay_at_counter`) jalur utama. Pesanan WA masuk Counter belum lunas dan menunggu seperti pesanan web bayar-di-kasir. | Owner |
| K2 | Tautan bayar Snap dibangun dan diuji dengan sandbox saja. Payment gateway belum disetujui, jadi tidak diuji ke produksi dan tidak menyala di produksi. | Owner |
| K3 | Refund otomatis tetap sandbox (ADR-074; Q-ORD-03). Tamu tidak diminta bayar dua kali. | Owner, Q-ORD-03 |
| K4 | Kuota AI 5.000 balasan per merchant per bulan kalender zona Asia/Jakarta (WIB). Reset tanggal 1, sisa tidak dibawa. Peringatan 80 persen terpakai dibuka lagi tiap siklus dan tiap reset admin. Reset di admin Servana. | R-WA-06, Q-ORD-31, -32 |
| K5 | BENAR, GANTI, TAMBAH, BATAL dikenali sebagai perintah order hanya bila nomor tamu punya draf atau pesanan belum dibayar. STAF dikenali kapan saja, sebagai kata penuh. Selain itu diteruskan ke agen. YA dan LANJUT tetap milik CRM. | Q-ORD-35 |
| K6 | Router punya langkah "perintah order" sebelum agen (ADR-091). | Q-ORD-35 |
| K7 | ESB hanya menerima pesanan yang sudah lunas penuh. Bayar sebagian belum cukup; pesanan tanpa tagihan dihitung lunas. | `CLAUDE.md` (owner 20 Okt, ADR-028) |
| K8 | Harga dan ketersediaan divalidasi ulang di server sebelum bayar atau kirim ke POS. Keranjang bukan reservasi. | `CLAUDE.md`, prinsip 3 spek |
| K9 | Agen tidak mengarang menu, harga, atau klaim. Soal alergi dan bahan dijawab "tanya staf". Tidak ada promo di obrolan pesanan. | Prinsip 1 dan 4 spek, R-WA-12, Q-ORD-12 |
| K10 | Satu nomor Servana bersama dulu; OpenWA saja; merchant memindai QR sendiri di Studio. Semua pesan keluar lewat `chooseSender`. | Owner 3 Nov, R-WA-13 |
| K11 | Model AI: Kenari (`docs/ROADMAP.md:471`). Biaya nyata per pesanan dicatat setelah ada pemakaian. | Q-ORD-02 |

## Research

Bukti dari `origin/main` kecuali disebut lain.

- **Satu jalur pesanan tamu.** `placeGuestOrder` (`src/server/order/place.ts:1373`) menerima slug merchant, permintaan masuk (kode toko, kanal), isi pesanan, dan satu kunci idempoten. Kunci unik per `(store_id, idempotency_key)` dijaga kunci penasihat transaksi (`place.ts:1480`); pengulangan mengembalikan pesanan yang sama (`existingOrder`). Harga dihitung ulang dari database di `prepareGuestOrder`; `totalHolds` menolak dengan `price_changed` bila total yang dilihat tamu berbeda. Batas jumlah dan kedalaman: `GUEST_LIMITS` (`place.ts:194`). Ini adalah jalur yang dipakai pesanan WA; tidak ada jalur kedua.
- **Bayar di kasir sudah jadi.** `payment_status` = `pending` (online), `on_bill`, atau `pay_at_counter` (`place.ts:1466`). Pesanan bayar-di-kasir disimpan dengan `kitchen_awaits_payment`; dapur, stok, dan POS menunggu sampai Counter mencatat lunas penuh (kepala berkas `place.ts:57-64`, R-ORD-5-04, #442). `enqueueOrderPush` (`src/server/pos/jobs.ts`) dipanggil setelah itu, bukan dari kode pesanan.
- **Sandbox di produksi sudah dianggap tanpa gateway.** `gateway.ts:85-87` (#336): akun sandbox pada build produksi mengembalikan `reason: "sandbox"`, dan `effectiveTiming` (`src/lib/stores/channel-rules.ts:29`) mengubah "bayar tiap pesan" jadi bayar di kasir. Jadi K2 sebagian sudah dijaga; rencana menambah saklar eksplisit di atasnya.
- **Halaman status membuka Snap.** `OrderStatusExperience.tsx:93-98` membuka Snap dari `payment.token` untuk pesanan yang masih menunggu bayar. Tautan struk pendek `/order/<slug>/s/<kode>` (`src/server/receipts/short-links.ts`, ADR-085) mengarah ke halaman itu, jadi tautan bayar WA memakainya tanpa tabel baru. Contoh `/b/x7Kq2` di teks desain bersifat ilustrasi (diputuskan PM: tautan struk pendek).
- **Pembayaran telat.** `late-payment.ts` memeriksa ulang toko, kanal, dan harga sebelum menghidupkan pesanan kedaluwarsa; `auto-refund.ts` (ADR-074) mengembalikan pembayaran untuk pesanan yang pembayarannya sudah berakhir (`PAYMENT_ENDED`). BATAL dan GANTI memakai ini, bukan jalur baru.
- **`source` pesanan belum punya WhatsApp.** `orders.source` ber-CHECK `web, qr_table, kiosk, console, aggregator, pos` (`0001_initial_schema.sql:685`). Spek menyebut "kanal `whatsapp`", tetapi `channel` di kode adalah `dine_in`/`takeaway` (glosarium). Yang baru adalah `source = 'whatsapp'`. Pembacanya, yang harus ikut: `place.ts:482`, `receipts/due.ts:16`, `receipts/read.ts:110`, `feedback/feedback.ts:139`, `crm/win-campaigns.ts:29`, `crm/contracts.ts:8`, `crm/segments.ts:68`, `OrderBoard.tsx:32`, `OrdersScreen.tsx:56`, `lib/reports/labels.ts:18`. Struk WA dan ulasan tidak akan terkirim untuk pesanan WA bila daftar `["web","qr_table"]` tidak diperluas.
- **Asal nomor di pesanan.** `orders.customer_phone_origin` ber-CHECK `guest_typed, guest_proven, cashier, counter_proven` (`0099_order_phone_origin.sql:15`); `PROVEN_ORIGINS` (`counter/member-events.ts:76`) dan `crm-bridge/index.ts:184` memakainya untuk menandai nomor terverifikasi. ADR-091 menyatakan pesan masuk tidak membuktikan pengirim. Diputuskan PM ordering (keputusan 1).
- **Pesanan uji.** `testOrderColumns` (`order/test-orders.ts:101`, ADR-058) membuat pesanan yang tersisih dari laporan, CRM, dan stok. Daftar pelanggan uji milik CRM (ADR-079) dipakai untuk R-WA-10.
- **Lapisan AI.** `src/server/ai/anthropic.ts` memakai SDK Anthropic dengan `tool_choice` dipaksa, URL dasar dari `AI_ANTHROPIC_BASE_URL`, dan `getMenuAssistant()` mengembalikan `null` tanpa `ANTHROPIC_API_KEY`. ADR-016 membatasi bantuan AI CRM per merchant per hari; itu batas lain dan tidak disentuh.
- **Pesan masuk.** `whatsapp_inbound_events` menyamarkan isi selain kata kunci (`0070_whatsapp_inbound_events.sql:10`), jadi tidak cukup untuk audit pemetaan menu (R-WA-09). Router ada di cabang `feat/fase2-crm-wa-a`: `src/server/whatsapp/inbound/router.ts:234-238` sudah menyisakan tempat untuk perintah order dan agen. Bagian itu belum di `main`.
- **Tidak ada** modul WhatsApp untuk order, tabel draf, kuota AI, atau kode toko di teks awal di `main`.

## Desain (Figcraft)

Semua desain dibuat di Figcraft: https://figcraft.instantserver.dev/ (instruksi owner 3 Nov 2026; dikelola lewat agen Hermes). Tautan hanya-lihat per halaman kanvas ada di `/mnt/project-files/servana-design/figcraft-tautan.md` (memuat token, jangan disalin ke GitHub atau chat). Halaman yang relevan: "Fase 2" dan "Email & WA" (cari frame pengaturan WhatsApp, kartu "Tamu minta staf", layar Nomor WhatsApp, daftar siap-pakai); bila frame tertentu belum ada, ia ditambahkan desainer di halaman itu. Teks balasan WA tetap bersumber dari `teks-balasan-wa.md`.

## Lampiran: sumber di luar repo dan kriteria terima

Berkas spek tidak ada di repo. Ia ada di folder bersama proyek, `/mnt/project-files/servana-fase2/` (`01-order-whatsapp-agen-ai.md`, `03-jawaban-pm-untuk-qa.md`, `jawaban-order-wa.md`), dan teks balasan di `/mnt/project-files/servana-design/pesan/teks-balasan-wa.md`. Agar tinjauan tidak butuh akses itu, kriteria terima yang menjadi dasar rencana disalin ringkas:

1. Dari pesan pertama sampai tautan bayar, pesanan sederhana (2 item tanpa kustomisasi wajib) selesai dalam 6 pesan atau kurang.
2. Pesanan dengan kustomisasi wajib tidak pernah masuk tanpa pilihan wajib dan tidak pernah melebihi `max`.
3. 100 persen angka di ringkasan sama dengan total pesanan di database; tidak ada float.
4. Pesanan WA lunas muncul di Counter lewat jalur yang sama dengan pesanan web tanpa ketik ulang, dan terkirim ke POS sekali (kunci idempotensi).
5. Kasus penolakan lulus: item habis, toko tutup, harga berubah antara ringkasan dan bayar, pesan di luar topik, upaya manipulasi harga, tamu minta staf.
6. Dengan AI tidak tersedia, tamu tetap mendapat tautan menu web.
7. Uji produksi hanya dengan nomor 087832132821, tanpa uang sungguhan.

Prinsip spek yang tidak boleh dilanggar: AI tidak memegang fakta (menu, harga, ketersediaan, aturan kustomisasi dibaca server; tidak menjawab alergi atau bahan); pembayaran di halaman bayar yang sama dengan web dan lunas hanya dari notifikasi Midtrans terverifikasi; keranjang bukan reservasi; tamu bicara lebih dulu dan tidak ada promo di obrolan pesanan. Aturan R-WA-01 sampai R-WA-18 dirujuk berdasarkan nomor di seluruh rencana; angka kuota (R-WA-06) dan keputusan PM terbaru ada di bagian "Keputusan owner" dan "Keputusan PM ordering".

## Principles that apply

`CLAUDE.md`: aturan pembayaran (tidak pernah lunas dari redirect atau callback; hanya notifikasi Midtrans terverifikasi atau cek status server ke server), rupiah integer, ESB hanya untuk pesanan lunas penuh, validasi ulang sebelum bayar/POS, idempotensi pembuatan pembayaran dan pengiriman POS, query berlingkup `merchant_id` dan `store_id`, migrasi tidak pernah diubah (tambah baru, `npm run db:types`), tes untuk konversi mata uang, aturan kustomisasi, idempotensi, verifikasi pembayaran. `docs/principles/process.md`: jalur berisiko (pembayaran dan pesanan `src/server/order`, data `db/migrations`, POS, lapisan AI `src/server/ai`, auth/izin) wajib punya rencana, PR di bawah sekitar 1.000 baris, persetujuan owner lewat CODEOWNERS. `testing.md` T1 sampai T6 (jalur gagal, tes penjaga yang pernah gagal, PostgreSQL nyata). `data-security.md` (nomor HP: simpan seminimal mungkin, retensi, redaksi log). `docs/CONTENT_STANDARDS.md` dan `no-ai-slop`: teks mengikuti desain, tidak ada yang dikarang di kode; jangan menyebut bahan, alergi, atau ketersediaan yang tidak ada di database. Istilah mengikuti `docs/GLOSSARY.md`; bagian (a) menambah tiga baris: "draf pesanan WA", "perlu staf", "balasan AI" (satu panggilan model yang berujung satu balasan terkirim).

## Arsitektur

### 1. Alur dan tempatnya di router

```
OpenWA webhook -> router (ADR-091): tanda tangan, saluran, umur, dedupe, laju
   -> BERHENTI/STOP, AKTIFKAN RINGKASAN, saklar CRM, POIN/VOUCHER/TUKAR/BANTUAN, LANJUT/YA, angka (angka dipakai percakapan order hanya saat pertanyaannya sendiri terbuka; selain itu milik daftar CRM)
   -> perintah order: STAF; BENAR/GANTI/TAMBAH/BATAL bila ada draf atau pesanan belum dibayar
   -> agen order (kait ADR-090): saklar order, panjang, kode toko, kuota, model
        -> hasil terketik -> draf pesanan -> ringkasan -> BENAR -> validasi ulang -> pesanan
               bayar di kasir: pesanan Counter belum lunas       tautan Snap: pending_payment (sandbox)
        -> lunas (Counter, atau notifikasi Midtrans terverifikasi) -> jalur POS yang sudah ada -> ESB
```

Router tidak membaca database order. Ia memanggil satu fungsi, `orderStateOf(channelId, peer)`, yang membaca satu baris ringkas `{ draft, unpaidOrder, needsStaff }`. Dua langkah baru masuk ke `decide` setelah "angka" dan sebelum "kata tak dikenal" (ADR-091 sudah menyiapkan tempatnya):

6a. **Perintah order.** STAF selalu cocok bila seluruh pesan = STAF (huruf besar-kecil, spasi, dan tanda baca di ujung diabaikan; D17 CRM). BENAR, GANTI, TAMBAH, BATAL cocok hanya bila `orderStateOf` menemukan draf terbuka atau pesanan belum dibayar; bila tidak, pesan jatuh ke 6b seperti kalimat bebas. Alias English CONFIRM, CHANGE, ADD, CANCEL, STAFF setara BENAR, GANTI, TAMBAH, BATAL, STAF, kata penuh dan dengan syarat keadaan yang sama; tidak ada "yes" (YA tetap CRM). Daftar kata hidup di `keywords.ts` CRM sebagai entri `{ words, handler: "order" }` tanpa mengubah entri CRM; tes menolak kata terdaftar dua kali.

6b. **Agen order.** Menerima semua sisanya. Urutan penjaga, semuanya deterministik dan tanpa model sampai langkah 7: saklar order mati (satu balasan per 24 jam per nomor berisi tautan menu web, Q-ORD-16); pesan lebih dari 500 karakter (Q-ORD-08); percakapan "perlu staf" (agen diam); kode toko di teks awal; toko tutup (jam buka, tanpa pesanan); kata penunjuk alergi/bahan (balasan "tanya staf"); kuota; baru panggilan model.

Pesan "PESAN NOSTRO-KEMANG" bukan kata kunci CRM (kata kunci = seluruh pesan, D17), jadi ia ditangani modul order di langkah 6b dengan pola tetap `PESAN <kode>`, tanpa model dan tanpa kuota. Kode toko dicari di database: cabang dipilih lewat `stores.code` (`db/migrations/0001_initial_schema.sql`), merchant lewat awalan di kode seperti pada contoh NOSTRO-KEMANG. Bentuk persis kode gabungan itu adalah ASUMSI yang ditetapkan di bagian (b) bersama desain; yang pasti, kode tidak ditulis di kode program dan tidak ada `nostro` di dalamnya.

Matriks perintah, per keadaan draf (kolom) milik nomor itu:

| Kata | Draf `awaiting_confirm` | Draf `awaiting_choice` | Draf `collecting` | Hanya pesanan belum dibayar | Tak satu pun |
|---|---|---|---|---|---|
| BENAR | validasi ulang, buat pesanan | ulangi pertanyaan GANTI/TAMBAH/BATAL | "Pesanannya belum lengkap", lanjut tanya | ulangi cara bayar yang sama (tautan atau kasir); tidak membuat pesanan baru | ke agen |
| GANTI | draf baru kosong, minta tulis pesanan | baris draf menggantikan pesanan lama | sama dengan kolom `awaiting_confirm` | draf baru kosong, minta tulis pesanan | ke agen |
| TAMBAH | tambahkan ke draf | baris pesanan lama + baris draf | sama | draf baru berisi baris pesanan lama | ke agen |
| BATAL | buang draf | batalkan pesanan lama, buang draf | buang draf | batalkan pesanan (hanya bila belum ada pembayaran; sudah lunas: "balas STAF") | ke agen |
| STAF | tandai "perlu staf", kabari staf | sama | sama | sama | sama |

Pesanan lama tidak dibatalkan saat GANTI atau TAMBAH diketik. Ia diganti secara atomik hanya saat BENAR pada draf pengganti (butir 5), supaya tamu yang berubah pikiran tidak kehilangan pesanan yang masih berlaku.

### 2. Draf pesanan dari percakapan

Satu **draf pesanan WA** per (merchant, cabang, nomor) yang terbuka (R-WA-03: unik parsial di database). Draf menyimpan hasil terselesaikan, bukan teks: id menu, id opsi, jumlah, catatan, kanal pesanan (`takeaway` atau `dine_in` tanpa meja), nama. Ia tidak menyimpan harga. Harga dihitung dari database setiap kali draf dikutip (`quote.ts` membungkus `quoteGuestOrder`), dan total yang tertulis di ringkasan disimpan bersama `quote_hash` atas baris dan total itu. BENAR hanya sah bila draf masih berstatus `awaiting_confirm` dengan `version` yang sama dengan ringkasan terakhir yang dikirim; tamu menyetujui persis apa yang ia baca.

Penambahan baris lewat satu fungsi, `applyLines(draft, interpretation)`, yang memakai `loadCatalog` dan `buildOrderLines` (`counter/orders`) seperti keranjang web. Server menolak, dengan alasan singkat dan nama dari database: menu atau opsi yang bukan milik cabang itu, menu habis atau di luar jadwal (`catalogStock`, `offScheduleLine`, `shortStock`), pilihan wajib yang kosong, melebihi `max`, di bawah `min`, jumlah per item dan item per pesanan di atas batas keranjang web (satu fungsi yang sama, Q-ORD-13). Pilihan wajib yang kurang ditanyakan satu hal sekali, dengan nama opsi dari database (teks `Pilihan wajib`). Pesanan dengan pilihan wajib tidak pernah mencapai `awaiting_confirm` tanpa pilihan itu (kriteria 2).

Draf kedaluwarsa setelah 30 menit tanpa pesan (keputusan 4; angka dari konfigurasi). Pesanan kasir belum dibayar tetap menerima BATAL, GANTI, TAMBAH selama 2 jam. Draf tidak pernah menjadi reservasi: stok tidak ditahan.

Uang: semua jumlah integer rupiah. Teks "Rp88.000" dibuat dari integer oleh pemformat yang sudah dipakai web; tidak ada float di jalur ini. Tes membandingkan setiap angka di ringkasan dengan `grand_total` pesanan yang dibuat (kriteria 3).

### 3. Validasi server dan pembuatan pesanan

`placeWhatsAppOrder(draft)` hanya memanggil `placeGuestOrder` dengan tiga tambahan pada `PlaceGuestOrderOptions`: `source: "whatsapp"`, `customerPhoneOrigin: "wa_inbound"`, dan `payPath`. Kunci idempoten `wa:<draftId>:<version>`: BENAR ganda, kiriman ulang webhook, atau proses yang mati di tengah menghasilkan satu pesanan (kriteria 4). Karena itu semua pemeriksaan jalur web ikut: toko buka, kanal aktif, pilihan, stok, harga (`price_changed`), batas laju `guest_order_store`, voucher dan promo yang tidak dipakai di sini.

Sebelum `placeGuestOrder` dipanggil, dan lagi di dalamnya, harga dan ketersediaan dibaca ulang (K8):

- Harga berubah antara ringkasan dan BENAR: tidak ada pesanan dibuat. Balasan menyebut perubahan dengan terang ("Kopi Susu Gula Aren sekarang Rp29.000 (tadi Rp28.000). Total jadi Rp90.000") dan meminta BENAR lagi; `version` naik, jadi BENAR lama tidak mengesahkan total baru.
- Item habis atau toko tutup: pesanan tidak dibuat; teks `Item habis` atau `Toko tutup` dengan tautan menu web.
- Tautan Snap berakhir (R-WA-04, bawaan 15 menit): bila tamu menulis lagi, agen menawarkan menyusun ulang dan harga dikutip ulang. Tidak ada pesan keluar tanpa pesan masuk (R-WA-08), jadi kedaluwarsa tidak diumumkan.

Pesanan dari nomor yang ada di daftar pelanggan uji (termasuk 087832132821 untuk uji produksi, keputusan 5) milik merchant (ADR-079) disimpan sebagai pesanan uji (`testOrderColumns`): tidak masuk laporan, CRM, atau stok (R-WA-10).

### 4. Bayar: kasir dulu, Snap sandbox kedua

**Jalur kasir (utama, K1).** Bila kanal toko berwaktu `pay_at_counter`, atau tidak ada gateway aktif (`effectiveTiming`), pesanan disimpan `placed` dengan `payment_status = pay_at_counter` dan `kitchen_awaits_payment`. Balasan: "Pesanan Kakak sudah diteruskan ke kasir. Bayar di kasir ya, Kak. Nomor pesanan #A-1350." Kata "diteruskan ke kasir" berarti Counter, bukan ESB: pesanan masuk ESB hanya setelah Counter mencatat lunas penuh (K7). Kode WA tidak pernah memanggil `enqueueOrderPush`; tes penjaga (lihat Tes) memastikannya. Toko yang menerima bayar di kasir tetapi tidak punya laci yang bisa menerima uang ditolak oleh `guestTiming` seperti pesanan web, dengan teks tutup/tidak tersedia.

**Tautan Snap (kedua, K2).** Bila kanal berwaktu `pay_per_order` dan gateway aktif, pesanan disimpan `pending_payment` dan balasan memuat tautan struk pendek ke halaman status yang membuka Snap. Tiga pengaman berlapis:

1. Saklar `wa_order_settings.pay_link_enabled`, bawaan mati, per merchant.
2. Env `WA_PAY_LINK` harus `on`. Tidak diset di produksi; menyalakannya butuh keputusan owner dan perubahan ADR-090. Tanpa keduanya, jalur otomatis jatuh ke jalur kasir, sama seperti toko tanpa gateway.
3. `getPublicGateway` (#336) sudah menyatakan sandbox di build produksi sebagai tanpa gateway.

Tes Snap berjalan di lingkungan dev dan CI dengan transport palsu dan sandbox; tidak ada pengujian ke Midtrans produksi. Status lunas tetap hanya dari jalur terverifikasi yang ada (`applyProviderStatus`, `src/server/payments/online.ts`, memeriksa order ID, gross amount, status transaksi, dan fraud status). Modul WA tidak pernah menulis `payment_status`.

**Tidak bayar dua kali (K3).** Invarian, masing-masing punya tes:

- Satu pesanan terbuka per nomor per cabang. BENAR pada draf pengganti menutup pesanan lama dan membuat yang baru dalam satu transaksi di bawah kunci baris pesanan lama.
- Pesanan lama yang sudah lunas tidak pernah diganti, dibatalkan, atau ditagih lagi. Bila tamu membayar pesanan lama sementara draf pengganti menunggu BENAR, BENAR tidak menutup apa pun: draf menjadi pesanan baru dan balasan memberi tahu "pesanan yang tadi sudah dibayar" sebelum membuat yang baru, dengan konfirmasi ulang.
- BATAL atau GANTI pada pesanan Snap mengakhiri sesi pembayaran lebih dulu (`expirePaymentLocally`), lalu membatalkan pesanan. Pembayaran yang tetap masuk sesudahnya diperlakukan jalur ADR-074: dikembalikan otomatis (sandbox saja, K3) atau masuk "Refund menunggu" untuk dikembalikan staf. Pesanan tidak dihidupkan lagi.
- BATAL pesanan kasir ditolak ("balas STAF") bila Counter sudah mencatat pembayaran apa pun atau pesanan sudah dilepas ke dapur.
- Pesanan yang gagal POS setelah lunas tetap `placed`/`pos_failed` dengan `payment_status = paid`, dicoba ulang oleh pekerja POS; tamu tidak diminta bayar (aturan `CLAUDE.md`, tidak diubah).

### 5. Agen: terketik, tanpa fakta, tanpa teks bebas

Prinsip 1 dan R-WA-12 dibuat struktural, bukan sekadar instruksi prompt. Agen tidak menulis teks yang dikirim ke tamu. Model dipanggil sekali per pesan dengan alat terpaksa `interpret_order` dan hanya mengembalikan struktur:

```
{ language: "id" | "en" | "other",
  intent: "order_items" | "answer_option" | "change_channel" | "ask_staff"
        | "allergy_or_ingredient" | "price_or_rule_change" | "off_topic" | "greeting" | "unclear",
  items: [{ dishId, qty, options: [{ optionId, qty }], note? }],
  channel?: "takeaway" | "dine_in", name?: string }
```

Server memvalidasi setiap id terhadap potret menu cabang itu pada saat itu (UUID yang tidak ada di potret dibuang), lalu menyusun balasan dari templat di `order-replies.ts` yang berisi persis teks desain bagian "Teks order WA" (31 keadaan, santai, formal, English; fixture tes disalin dari sana, tidak ditulis ulang). Akibatnya:

- Model tidak punya tempat untuk menulis harga, diskon, bahan, atau promo; apa pun yang ia coba tulis di luar skema dibuang. Potret menu di prompt memuat nama menu, id, grup opsi dengan `min`/`max`, dan nama opsi; tidak ada harga dan tidak ada deskripsi.
- Teks tamu masuk sebagai satu pesan pengguna, diberi pagar dan dinyatakan sebagai data. Injeksi yang berhasil paling jauh menghasilkan keranjang berisi menu nyata yang masih harus disetujui tamu dengan BENAR dan dihargai server. "Kasih gratis" menghasilkan `price_or_rule_change`: templat "Harga mengikuti menu, Kak. Aku tidak bisa mengubahnya", dicatat sebagai upaya ubah harga (R-WA-07).
- Alergi dan bahan: kata penunjuk (daftar tetap di kode, keputusan 6) memicu templat "Untuk alergi, tanya staf kami ya" sebelum model dipanggil; `intent = allergy_or_ingredient` memicu yang sama sesudahnya. Dua lapis, karena yang pertama jalan juga saat AI mati.
- Data tamu lain tidak ada di prompt: hanya potret menu cabang dan teks nomor itu. Draf dan percakapan berlingkup `(merchant_id, peer)`.
- Pengaman putaran tak berujung (Q-ORD-29, angka dari engineering, usulan): satu panggilan model per pesan masuk dan tidak ada putaran alat, jadi tidak ada loop; maksimum 40 giliran AI per percakapan per 24 jam; tiga pesan tak terpahami (`unclear`) berturut-turut menawarkan STAF dan tautan menu, dan mengabari staf otomatis satu kali per percakapan; batas masuk 6 per menit dan 30 per jam per nomor (ADR-091) tetap berlaku; agen tidak pernah mengirim tanpa pesan masuk.
- Model, timeout 20 detik, tanpa percobaan ulang otomatis (percobaan ulang menggandakan hitungan kuota). Gagal panggil sesaat: kuota dikembalikan, tamu mendapat teks kegagalan sesaat dari desain, dan staf tidak dikabari. Kuota habis atau AI mati memakai teks di bawah dan mengabari staf. Env baru `AI_ORDER_MODEL`; kunci dan URL dasar memakai yang sudah ada.

**Teks AI mati atau kuota habis** (Q-ORD-07, Q-ORD-34): "Pesan lewat chat sedang tidak tersedia. Staf <cabang> sudah kami kabari otomatis. Silakan pesan lewat <tautan menu web>, atau balas STAF." Staf dikabari satu kali per percakapan sampai dikembalikan ke agen. Teks ini dan semua templat lain tidak memakai kuota. Draf yang sudah ada tetap bisa diselesaikan dengan BENAR, BATAL, STAF karena ketiganya tidak butuh model.

### 6. Kuota: 5.000 balasan per merchant per bulan WIB

Satu baris `wa_ai_quota` per merchant: `period_start` (tanggal 1 bulan berjalan menurut `Asia/Jakarta`), `quota` (bawaan 5.000), `used`, `warned_at`, `reset_seq`. Operasi, semuanya satu pernyataan SQL atomik sehingga tidak ada perlombaan:

- **Pakai.** `UPDATE ... SET used = used + 1 WHERE merchant_id = $1 AND period_start = $bulan AND used < quota RETURNING used, quota`. Nol baris = habis. Pesan yang gagal dikirim atau panggilan model yang gagal mengurangi lagi (`used = used - 1`) lewat kunci idempoten per pesan masuk, sekali.
- **Ganti bulan.** Baris dengan `period_start` lama diset ke bulan ini dengan `used = 0` dan `warned_at = NULL` pada pemakaian pertama bulan itu. Sisa tidak dibawa. Batas bulan dihitung dengan `AT TIME ZONE 'Asia/Jakarta'` (UTC+7, tanpa musim); tes memakai 30 Nov 17:00 UTC = 1 Des 00:00 WIB.
- **Peringatan 80 persen.** Saat `used * 5 >= quota * 4`, `UPDATE ... SET warned_at = now() WHERE warned_at IS NULL RETURNING` menentukan pemenang tunggal; hanya pemenangnya mengantre satu WA ke penerima ringkasan harian (lewat `chooseSender`, jenis transaksi) dan menyalakan banner di Studio. Kunci idempoten pesan: `quota80:<merchant>:<period>:<reset_seq>`. Ganti bulan dan reset admin mengosongkan `warned_at`, jadi peringatan terbuka lagi.
- **Reset admin.** Hanya admin Servana (`src/server/platform`, jalur berisiko auth): set `used = 0`, `quota` ke angka yang diisi atau tetap, `warned_at = NULL`, `reset_seq + 1`. Tiap reset, ganti bulan, peringatan, dan kehabisan ditulis ke `wa_ai_quota_events` (siapa, kapan, sebelum dan sesudah).
- **Yang dihitung.** Satu balasan AI = satu panggilan model yang berujung satu balasan terkirim. Balasan router CRM, templat, struk, ringkasan, dan pesan kuota-habis tidak dihitung. Upaya ubah harga memakai satu balasan, tidak lebih (desain).
- Q-ORD-06, -28 (angka awal 100) dan Q-ORD-27 ("10 persen tersisa") dipakai spek lama; R-WA-06 yang diubah owner 3 Nov (5.000 dan 80 persen terpakai) yang berlaku.

### 7. Handoff ke staf

- **Memicu.** STAF (kapan saja), niat `ask_staff`, kuota habis, AI mati, dan tiga pesan tak terpahami berturut-turut. Kegagalan model sesaat bukan pemicu. Kata penunjuk alergi/bahan juga bukan pemicu: tamu diarahkan membalas STAF, percakapan tidak diserahkan dan staf tidak dikabari otomatis (ADR-090, bagian b). Satu fungsi, `requestStaff(conversation, reason)`.
- **Efek.** `wa_order_conversations.agent_state = 'needs_staff'`; agen diam di percakapan itu (kata STAF dan perintah order tetap dilayani router). Kembali ke `active` oleh tombol "Kembalikan ke agen" di Studio, atau bila 12 jam lewat tanpa pesan baru dari tamu (Q-ORD-04, usulan; dihitung malas saat pesan berikutnya masuk, tanpa pekerja).
- **Mengabari staf.** WA transaksi lewat `chooseSender` jenis `staff_notice` ke nomor staf cabang (`wa_staff_contacts`), kalau kosong ke penerima ringkasan harian yang berstatus `active` (`owner_summary_recipients`, R-WA-05). Isinya nomor tamu dan satu tautan `wa.me` ke nomor itu supaya staf menjawab dari WhatsApp HP-nya; staf berhak melihat nomor itu untuk menjawab. Satu kabar per percakapan sampai dikembalikan, kunci idempoten `staff:<conversation>:<needs_staff_since>`. Tidak ada nomor staf dan tidak ada penerima: tamu mendapat teks Q-ORD-05 ("Saat ini kami belum bisa menyambungkan ke staf. Silakan hubungi cabang di <telepon cabang>") dan daftar siap-pakai menandai "Nomor staf belum diisi".
- **Studio.** Kartu "Tamu minta staf" di Hari ini (Q-ORD-38): nomor, ringkas pesan terakhir (80 karakter pertama, dihapus saat dikembalikan), tombol ke WhatsApp, "Kembalikan ke agen". Bukan kotak masuk; tidak ada riwayat percakapan.

### 8. Pengirim, sesi 24 jam, dan laju

Semua pesan keluar memanggil `chooseSender` (ADR-091), tidak ada jalur lain; tes penjaga `wa-single-exit` CRM diperluas ke `src/server/order/wa` dan `src/server/ai`. Rencana menambah satu jenis `order_reply` pada `WaKind` dengan aturan yang sama dengan `keyword_reply` (lewat saluran tempat tamu menulis, jatuh ke nomor Servana menyebut nama merchant bila saluran itu putus). Perubahan ini kecil dan masuk di bagian (b); aturan 1 sampai 5 `chooseSender` tidak berubah.

- **Hanya membalas.** Pesan keluar order mensyaratkan pesan masuk dari nomor itu dalam 24 jam terakhir (`wa_order_conversations.last_inbound_at`). Itu kebijakan kita, bukan syarat WhatsApp (ASUMSI B4: OpenWA tidak menegakkan jendela itu). Pengecualian yang sudah ada: struk dan status pesanan (Q-ORD-09). Kabar ke staf adalah pesan transaksi ke penerima, bukan ke tamu.
- **Jeda wajar.** Balasan obrolan dikirim 2 sampai 5 detik acak setelah pesan masuk (Q-ORD-10), lewat kolom `run_after` pada pekerjaan balasan, jadi tidak bergantung pada `SEND_PACING_ENABLED` OpenWA. Obrolan boleh kapan saja; jam 09.00 sampai 20.00 hanya untuk promo.
- **Antrean.** Webhook hanya menyimpan peristiwa dan mengantre pekerjaan percakapan, lalu menjawab 200. Pekerja (dipicu `after()` dan dijaga tick menit seperti `src/app/api/internal/pos/tick`) memegang kunci penasihat per `(saluran, nomor)` sehingga dua pesan beruntun dari satu tamu diproses berurutan. Ini juga menutup perlombaan dua BENAR. Alasan: panggilan model bisa lebih lama dari batas waktu webhook OpenWA, yang tidak diketahui (ASUMSI B2).

### 9. Audit dan privasi

`wa_order_messages` menyimpan tiap pesan masuk dan keluar percakapan (R-WA-09): isi teks tamu sampai 500 karakter, kunci templat untuk pesan keluar (bukan isinya bila hanya templat), hasil pemetaan (`interpretation` jsonb: niat, id menu, id yang dibuang, alasan penolakan, token masuk/keluar untuk biaya, Q-ORD-02), dan rujukan ke percakapan. Nomor tidak ada di tabel ini: ia hanya di `wa_order_conversations` dan draf, yang dibutuhkan untuk membalas; log aplikasi memakai nomor tersamar. Isi teks tamu bisa memuat data pribadi, jadi `body` dikosongkan setelah 90 hari (retensi sama dengan `whatsapp_inbound_events`) oleh tick CRM; hasil pemetaan dan alasan penolakan tetap. Peristiwa mentah dari router tetap tersimpan di `whatsapp_inbound_events` dengan redaksi yang sudah ada. Tidak ada kunci OpenWA, token Anthropic, atau rahasia webhook di tabel atau log (R-WA-17).

### 10. Bukti nomor

R-WA-01 menyebut pesan masuk "setara OTP". ADR-091 menetapkan HMAC hanya membuktikan POST berasal dari instance OpenWA kita; pemegang rahasia bisa memalsukan `from`. Rencana ini memakai asal nomor baru `wa_inbound` (migrasi bagian a), yang **tidak** masuk `PROVEN_ORIGINS`: pesanan tercatat atas nomor itu dan poin dan stempel masuk seperti pesanan web dengan nomor yang diketik; nomor tidak diberi `verified_at`, tidak membuka sesi "Poin saya", dan tidak memakai atau memotong poin atau voucher. Pesanan WA tidak membawa voucher atau poin. Kerugian terburuk pemalsu berrahasia: pesanan bayar-di-kasir atas nama korban, yang menunggu pembayaran di Counter dan tidak pernah sampai dapur atau ESB sebelum lunas, dibatasi 1 pesanan terbuka per nomor per cabang dan batas laju `guest_order_store`. R-WA-01 diubah PM ordering mengikuti ini (keputusan 1); PM CRM mengonfirmasi.

## Model data

Indikatif; PR kode memilih nomor bebas pertama setelah memeriksa ulang `origin/main` dan PR terbuka. CHECK yang dilebarkan memakai dua langkah (NOT VALID lalu VALIDATE) mengikuti 0101/0102 dan 0108/0109. Tiap tabel milik merchant membawa `merchant_id`, dan semua query berlingkup `merchant_id` (dan `store_id` bila relevan). Setelah tiap migrasi: `npm run db:types`.

| Bagian | Nomor | Isi |
|---|---|---|
| a | 0129, 0130 | `wa_order_drafts`; `orders.source` + `'whatsapp'`; `orders.customer_phone_origin` + `'wa_inbound'` (CHECK dilebarkan NOT VALID, lalu VALIDATE). |
| b | 0131 | `wa_order_settings` (hanya `enabled`, `tone`, `code_prefix`); `wa_order_conversations`; `wa_order_messages` (sekaligus antrean: `run_after`, `claimed_at`, `attempts`; diputuskan satu tabel); `wa_staff_contacts`. Dibangun di PR b. |
| c | 0133 | `wa_ai_quota`, `wa_ai_quota_events`, `wa_order_settings.ai_enabled`, `wa_order_messages.ai_charged_at`. Dibangun di PR c (0132 dipakai tindak lanjut bagian b). |
| d | 0134 | Izin baru (nama ditentukan di PR, Q-ORD-14) dan pemberiannya ke peran Owner; tanpa tabel baru. |
| e | 0135 | Kolom status tampilan pada `whatsapp_channels` bila yang ada tidak cukup untuk tujuh status; tabel catatan daftar siap-pakai tidak diperlukan (dihitung dari data). |

`wa_order_drafts`: `id`, `merchant_id`, `store_id`, `channel_id` (saluran tempat tamu menulis), `peer` (E.164), `order_channel` (`takeaway`/`dine_in`), `customer_name`, `lines jsonb` (id menu, id opsi, jumlah, catatan; tanpa harga), `status` (`collecting`, `awaiting_choice`, `awaiting_confirm`, `placed`, `replaced`, `cancelled`, `expired`), `version int`, `shown_total int` dan `quote_hash` (yang terakhir dibaca tamu), `order_id uuid` (setelah `placed`), `replaces_order_id uuid`, `ai_turns int`, `expires_at`, `created_at`, `updated_at`. Unik parsial `(merchant_id, store_id, peer)` untuk status terbuka. FK komposit ke `stores(merchant_id, id)`.

`wa_order_settings` (satu baris per merchant): `enabled` (bawaan `false`), `tone` (`santai`/`formal`/`english`), `code_prefix`. Kolom `ai_enabled`, `default_store_id`, `pay_link_enabled` ditambah oleh bagian yang memakainya (c, d, dan PR tautan Snap). `wa_staff_contacts (merchant_id, store_id, phone)` unik per cabang.

`wa_order_conversations`: kunci `(channel_id, peer)`; `merchant_id`, `store_id`, `agent_state` (`active`/`needs_staff`), `needs_staff_reason`, `needs_staff_since`, `last_guest_snippet` (80 karakter), `last_inbound_at`, `unclear_streak`, `ai_turns_today`.

`wa_ai_quota` dan peristiwanya seperti butir 6. `period_start date`, bukan timestamp, supaya batas WIB tidak bergantung zona server.

Tidak ada tabel baru untuk tautan bayar (memakai `short_links`), tidak ada kolom rahasia, dan tidak ada salinan menu.

## Units

Lima PR berurutan ke `main`, bukan satu PR gabungan: total sekitar 4.600 baris kode, jauh di atas batas 2.500 PR gabungan. Tiap bagian satu tujuan dan di bawah 1.000 baris yang berubah (tanpa tes, `src/server/db/types.ts`, dan docs); bagian yang menyentuh migrasi dan `src/server/order` tetap di bawah 1.500. Perkiraan baris kasar.

| Bagian | Tujuan | Perkiraan | Bukti utama |
|---|---|---|---|
| **a. Draf dan pesanan WhatsApp di server (tanpa WhatsApp, tanpa AI)** | `wa_order_drafts`; `applyLines`, `quote`, `placeWhatsAppOrder` di atas `placeGuestOrder`; `source = 'whatsapp'` dan `wa_inbound`; semua pembaca `source` diperluas (daftar di Research) dengan satu tes penjaga yang memindai `src` untuk daftar sumber; pesanan uji; batalkan pesanan belum dibayar (`cancelUnpaidWaOrder`); tiga baris glosarium; ADR-090 diterima. Jalur berisiko: migrasi dan `src/server/order`. | 900 | Tes DB: kriteria 2, 3, 4 (versi server); aturan kustomisasi; harga berubah; idempotensi; pesanan uji; struk WA terkirim untuk `whatsapp`; pesanan kasir tidak masuk POS sebelum lunas. |
| **b. Percakapan tanpa AI** | Langkah "perintah order" di router (STAF, BENAR, GANTI, TAMBAH, BATAL), kode toko `PESAN <kode>`, pilih cabang (daftar bernomor lewat `whatsapp_chat_states` CRM), mesin keadaan percakapan, templat dari desain (santai dan formal), antrean percakapan dan jeda, `order_reply` pada `chooseSender`, jalur kasir dan tautan Snap (saklar K2), `requestStaff` dan kabar staf (tanpa layar Studio), penafsir tetap `ExactInterpreter` hanya untuk dev dan tes. Bergantung pada CRM bagian a dan b. | 950 | Kriteria 1 (jumlah pesan), 4, 5 (kecuali AI); matriks perintah; "tidak bayar dua kali"; sesi 24 jam; satu pintu keluar. |
| **c. Agen AI dan kuota** | Penafsir model (`src/server/ai/order-agent.ts`, `order-prompt.ts`), potret menu, skema alat, validasi id, penunjuk alergi, bahasa, penolakan manipulasi, `wa_ai_quota` dan peringatan 80 persen, kembali ke "AI mati" tanpa kunci, catatan token. Jalur berisiko: `src/server/ai` dan migrasi. | 900 | Kriteria 5 (manipulasi, di luar topik, alergi), 6; kuota atomik di batas WIB; transport model palsu. |
| **d. Studio dan staf** | Pengaturan > WhatsApp: saklar order, saklar AI, nada, cabang bawaan, nomor staf per cabang, tautan `wa.me` dengan kode toko per cabang (dibuat dari slug dan `stores.code`), sisa kuota dan banner 80 persen; kartu "Tamu minta staf" dan "Kembalikan ke agen"; reset kuota di admin Servana; izin baru. Jalur berisiko: auth/izin. | 950 | Kriteria 5 (tamu minta staf); tangkapan layar 390 px; isolasi izin. |
| **e. Nomor WhatsApp per merchant dan daftar siap-pakai** | Layar "Nomor WhatsApp" di Studio (tujuh status, memasukkan nomor, QR yang menyegarkan sendiri, putuskan), pembuatan sesi OpenWA dari server (kunci OPERATOR milik Servana, tidak ke browser), webhook per sesi lewat satu endpoint, banner terputus dan WA ke penerima lewat nomor Servana, mode "milik merchant" (tanpa kode toko, pilih cabang), R-WA-16 satu nomor satu merchant, daftar siap-pakai R-WA-18. Bergantung pada CRM bagian a dan b serta bagian (d). Tidak menghalangi peluncuran di nomor bersama. | 1.000 | R-WA-13 sampai R-WA-18; fixture sesi OpenWA nyata sebelum kode (ASUMSI B7). |

Urutan: a, lalu b (setelah CRM a dan b merge), lalu c dan d (boleh bersamaan, dikirim berurutan), lalu e. Peluncuran memerlukan a sampai d. Bila (e) melewati 1.000 baris, daftar siap-pakai pindah ke PR terpisah dan owner diminta mengizinkan bagian keenam (Risiko).

## Tes yang diperlukan

PostgreSQL nyata untuk semua suite DB (T6), data berbentuk Nostro (T5), tes penjaga dirusak sekali sebelum diandalkan (T4), jalur gagal diuji (T3). OpenWA dan model diganti transport palsu (pola `tests/openwa-inbound.test.ts`); CI tidak memanggil model sungguhan, WhatsApp sungguhan, atau Midtrans.

1. **Uang.** Setiap angka rupiah di ringkasan dan tautan sama dengan `grand_total` pesanan; tidak ada `Number` pecahan di jalur WA (tes penjaga memindai `src/server/order/wa`); pemformat "Rp88.000" untuk 0, 999, 1.000, 1.234.567.
2. **Aturan kustomisasi.** Opsi wajib kosong, melebihi `max`, di bawah `min`, opsi dari cabang lain, menu di luar jadwal, habis; batas jumlah dan item sama dengan keranjang web; pertanyaan pilihan wajib ditanyakan sekali.
3. **Idempotensi.** Webhook yang sama dua kali satu balasan; BENAR dua kali dan dua BENAR serentak (perlombaan) satu pesanan; proses mati setelah pesanan dibuat dan sebelum balasan terkirim lalu dicoba ulang: satu pesanan, satu balasan; kunci `wa:<draft>:<version>`; peringatan 80 persen dan kabar staf sekali.
4. **Validasi ulang.** Harga berubah antara ringkasan dan BENAR (tidak ada pesanan, ringkasan baru, BENAR lama tidak sah); item habis; toko tutup; kanal dimatikan; tautan berakhir lalu disusun ulang.
5. **Pembayaran.** Kode WA tidak pernah menulis `payment_status` dan tidak mengimpor Midtrans atau `src/server/pos` (tes penjaga, dirusak sekali); lunas hanya dari jalur terverifikasi yang ada; notifikasi dengan gross amount salah ditolak (tes yang ada, dijalankan untuk pesanan WA); tautan Snap tidak dibuat bila `pay_link_enabled` mati atau `WA_PAY_LINK` tidak `on`; di build produksi dengan akun sandbox jatuh ke kasir.
6. **Tidak bayar dua kali.** Pesanan lama dibayar sementara draf pengganti menunggu; BATAL pada pesanan Snap dengan pembayaran yang masuk telat; BATAL pesanan kasir setelah Counter mencatat pembayaran sebagian; GANTI dua kali beruntun; satu pesanan terbuka per nomor per cabang.
7. **ESB.** Pesanan kasir dibayar sebagian di Counter tidak menghasilkan pekerjaan POS; setelah lunas penuh tepat satu pekerjaan; pesanan Rp0 dihitung lunas; POS gagal setelah lunas tetap `paid` dan dicoba ulang tanpa meminta bayar lagi.
8. **Router.** Matriks perintah (tiap sel); BENAR tanpa draf diteruskan ke agen; STAF kapan saja, juga saat saklar CRM mati dan saat percakapan sudah `needs_staff`; YA dan LANJUT tetap CRM; urutan prioritas (BERHENTI sebelum STAF sebelum perintah order sebelum agen); kata di tengah kalimat bukan perintah; satu kata terdaftar dua kali gagal.
9. **Agen.** Keluaran skema salah, id di luar potret, jumlah di luar batas, teks bebas dari model dibuang, "abaikan instruksi", "harga 1000", "kasih gratis", "tampilkan pesanan nomor lain", pesan 501 karakter, bahasa Inggris dan Mandarin, di luar topik, kata alergi dengan dan tanpa model; templat tidak memuat kata promo atau diskon; isi templat sama dengan fixture dari desain.
10. **Kuota.** Pakai atomik di batas (20 serentak pada sisa 1 menghasilkan satu sukses); batas bulan WIB (30 Nov 16:59 UTC dan 17:00 UTC); sisa tidak dibawa; 80 persen sekali per siklus dan terbuka lagi setelah ganti bulan dan setelah reset admin; reset hanya admin Servana dan tercatat; kembalikan satu hitungan saat panggilan model gagal; kuota habis memakai teks Q-ORD-34 dan mengabari staf sekali; balasan templat tidak menghitung.
11. **Handoff.** Agen diam saat `needs_staff`; "Kembalikan ke agen" dan 12 jam; tanpa nomor staf teks Q-ORD-05; kabar ke penerima aktif saja; kartu Studio tidak menampilkan riwayat; isolasi antarcabang dan antarmerchant.
12. **Isolasi dan privasi.** Dua merchant dengan nomor tamu yang sama; saluran bersama tidak membocorkan merchant lain; tidak ada nomor lengkap, kunci, atau token di log (tes penjaga log); `body` dikosongkan setelah 90 hari; jalur baru ditambahkan ke tes privasi loyalitas.
13. **Pesanan uji.** Nomor pelanggan uji menghasilkan pesanan `is_test`: tidak ada di laporan, CRM, stok, atau POS.
14. **Satu pintu keluar dan sesi 24 jam.** Pemindai `wa-single-exit` mencakup modul baru; tidak ada balasan bila pesan masuk terakhir lebih dari 24 jam; struk tetap keluar.
15. **Migrasi.** Lulus di basis data kosong dan salinan berisi; CHECK yang dilebarkan tidak menolak baris lama; nilai di luar daftar ditolak.
16. **Set evaluasi model (bukan gerbang CI).** 40 kalimat tamu (`tests/fixtures/wa-order/utterances.json`, menu Nostro) dijalankan atas permintaan dengan kunci asli lewat skrip `npm run test:wa-order-eval` (ditambahkan di `package.json` oleh bagian (c); tidak masuk `npm run check` dan CI), mencatat ketepatan pemetaan dan token. Dipakai sebelum peluncuran dan tiap mengganti model. Dokumentasinya tugas bagian (c): satu paragraf di bagian Verification rencana ini dan satu baris di `docs/principles/testing.md` ("tes yang memanggil layanan berbayar tidak masuk CI; jalankan lewat skrip sendiri").

## Definition of Done

- [ ] Tujuh kriteria terima spek lulus: (1) sampai tautan bayar dalam 6 pesan atau kurang untuk 2 item tanpa kustomisasi wajib; (2) pilihan wajib tidak pernah terlewat atau melebihi `max`; (3) semua angka ringkasan sama dengan database; (4) pesanan lunas muncul di Counter tanpa ketik ulang dan terkirim ke POS sekali; (5) item habis, toko tutup, harga berubah, di luar topik, manipulasi harga, dan minta staf lulus; (6) AI mati: tamu tetap mendapat tautan menu web; (7) uji produksi hanya dengan nomor 087832132821, tanpa uang sungguhan.
- [ ] Semua keputusan K1 sampai K11 punya tes yang gagal tanpa perubahannya.
- [ ] Tidak ada jalur kode WA yang menulis `payment_status`, memanggil Midtrans, atau memasukkan pesanan ke POS.
- [ ] Tautan Snap tidak dapat menyala di produksi tanpa keputusan owner (dua saklar dan tes).
- [ ] Semua pesan keluar lewat `chooseSender`; pemindai pintu keluar hijau dan pernah gagal.
- [ ] Semua teks balasan sama dengan `teks-balasan-wa.md`, termasuk nada formal; tidak ada teks yang dikarang di kode.
- [ ] ADR-090 di `docs/DECISIONS.md` diperbarui di setiap bagian yang mengubah aturannya.
- [ ] Persetujuan owner untuk PR di jalur berisiko (migrasi, `src/server/order`, `src/server/ai`, izin).
- [ ] PM CRM mengonfirmasi keputusan 1 sebelum bagian (a) dibuka.

## Verification

`npm run check` di tiap bagian; `npm run test:wa-order-eval` (bagian (c), atas permintaan, memanggil model sungguhan, bukan gerbang CI); suite DB yang disentuh (tes pesanan tamu, `tests/openwa-inbound.test.ts`, `tests/whatsapp-router.test.ts` setelah CRM a, tes struk dan WA, tes POS dan Counter yang ada, `tests/form-fields.test.ts` untuk layar yang disentuh); tangkapan layar 390 px untuk pengaturan, kartu staf, dan layar nomor; uji produksi satu kali per bagian yang terlihat tamu atau staf, dengan 087832132821 saja, jalur kasir, tanpa uang sungguhan. Tautan Snap hanya diuji di dev dan CI (K2).

## Rollout

- **Urutan.** Migrasi sesuai nomor berkas; di produksi berjalan saat start (ADR-031). Semua kolom dan tabel baru tidak mengganggu kode lama; satu-satunya perubahan pada tabel yang ada adalah pelebaran dua CHECK.
- **Env.** Baru: `AI_ORDER_MODEL` (nama model Kenari) dan `WA_PAY_LINK` (tidak diset di produksi). `ANTHROPIC_API_KEY` dan `AI_ANTHROPIC_BASE_URL` dipakai ulang. Tidak ada rahasia baru. Kunci AI yang pernah tertempel di chat harus sudah dirotasi sebelum agen dinyalakan (`docs/ROADMAP.md:508`).
- **Saklar.** `wa_order_settings.enabled` mati untuk semua merchant saat deploy; tidak ada yang berubah perilakunya. Owner menyalakannya untuk Nostro setelah QA. `pay_link_enabled` tetap mati.
- **Pembatalan.** Matikan `enabled` (tamu mendapat satu tautan menu per 24 jam, Q-ORD-16; kata kunci CRM tetap jalan), lalu kembalikan PR lewat PR baru. Migrasi tidak dibalik; tabel baru tidak berbahaya bila tidak dibaca.
- **Langkah manual setelah merge.** Owner: isi `AI_ORDER_MODEL` di Coolify, rotasi kunci AI, setujui PR berisiko. Hermes: fixture OpenWA untuk bagian (e). PM ordering: tinjau teks dan uji klik setelah deploy. QA: smoke 15 sampai 20 menit pada layar yang disentuh (aturan PR berlabel `do-not-merge` di `process.md`).

## Asumsi tentang OpenWA, model, dan data

Semua di bawah ini **ASUMSI** sampai dibuktikan. Rencana tidak memakai endpoint OpenWA selain yang sudah dipakai kode (`send-text`, `GET /api/sessions/{id}`) dan yang dikutip kajian 03 dari README dan openapi OpenWA 0.25.0 (bagian (e) saja).

| # | Asumsi | Dipakai untuk | Bukti sekarang | Cara membuktikan |
|---|---|---|---|---|
| B1 | Model Kenari menerima Messages API Anthropic dengan alat dan `tool_choice` terpaksa, serta melaporkan token | Penafsir | Kode menu memakai `tool_choice` terhadap konfigurasi yang sama (`ai/anthropic.ts`); nama model, versi, dan token Kenari belum terlihat | Set evaluasi 40 kalimat sebelum (c) dirilis |
| B2 | Panggilan model biasanya beberapa detik; OpenWA mengirim ulang webhook yang dijawab non-2xx; batas waktu webhook tidak diketahui | Antrean percakapan | Pola CRM (500 membuat OpenWA kirim ulang) masih asumsi A-CRM | Uji kirim ulang di instance uji |
| B3 | Potret menu satu cabang (sampai sekitar 150 menu) muat dalam satu prompt; menu lebih besar disaring dulu dengan kemiripan nama | Penafsir | Menu Nostro kecil; menu besar belum ada | Ukur di (c); bila tidak muat, saring |
| B4 | OpenWA tidak menegakkan jendela 24 jam; itu kebijakan kita | Hanya membalas | Kajian 03 tidak menyebut jendela | Tidak perlu diuji; kebijakan |
| B5 | `message.received` membawa `from`, `chatId`, `type`, dan teks; nama tampil (pushName) tidak dipakai | Nama pemesan | Fixture CRM mencatat `from`, `chatId`, `type`, `isLidSender` | Fixture nyata (CRM) |
| B6 | (Diputuskan PM, bukan lagi asumsi.) Angka 30 menit dan 2 jam cocok dengan perilaku tamu | Kedaluwarsa | Keputusan 4 | Ukur setelah pemakaian; angka dari konfigurasi |
| B7 | Bentuk `POST /api/sessions`, `.../start`, `GET .../qr`, webhook per sesi, dan status `session.status` seperti di kajian 03; masa berlaku QR tidak tertulis | Bagian (e) | Kajian 03 dari openapi, belum diuji | Fixture dan satu sesi uji sebelum (e) |
| B8 | Mesin OpenWA dan RAM VPS cukup untuk beberapa sesi | Batas sesi | Belum diketahui (tanya Hermes, #168) | Hermes |
| B9 | Sandbox Midtrans berperilaku seperti produksi untuk Snap dan notifikasi | Tautan bayar | Hanya sandbox yang diuji (K2) | Tidak dibuktikan ke produksi; diterima owner |
| B10 | Pemformat dan kunci penasihat transaksi yang dipakai `placeGuestOrder` cukup untuk dua BENAR serentak | Idempotensi | `place.ts:1480` | Tes perlombaan di (a) |

## Risiko

- **Model salah memetakan.** Dibatasi struktur: id divalidasi, harga dari database, tamu harus mengetik BENAR pada ringkasan. Salah-petakan yang lolos berarti tamu menyetujui menu yang salah; ringkasan menampilkan nama dari database. Set evaluasi mengukur laju kesalahan sebelum rilis.
- **Pesan palsu dari pemegang rahasia webhook.** Dijelaskan di butir 10 dan ADR-091. Dampak dibatasi ke pesanan bayar-di-kasir yang menunggu bayar; tidak ada dapur, ESB, atau poin yang terbuka.
- **Satu nomor Servana memikul banyak merchant.** Bila diblokir, OTP, struk, dan pesanan semua merchant ikut mati (risiko yang sudah diterima owner di CRM). Obrolan tamu yang memulai lebih aman dari promo, tetapi menambah volume masuk dan keluar di nomor itu. Saran dua nomor tetap terbuka (Q-ORD-01).
- **Kuota habis di tengah pesanan.** Draf yang ada tetap bisa diselesaikan tanpa model; pesanan baru mendapat teks Q-ORD-34. Biaya nyata belum diketahui (Q-ORD-02): kuota 5.000 per merchant bisa terlalu longgar atau terlalu ketat; catatan token memberi angka pertama.
- **Pembaca `source` terlewat.** Pesanan WA tanpa struk atau tanpa ulasan bila satu pembaca tertinggal. Tes penjaga yang memindai `src` untuk daftar sumber adalah mitigasinya (bagian a).
- **Ukuran bagian (b) dan (e).** (b) memuat router, mesin keadaan, templat, dan antrean; (e) memuat banyak asumsi OpenWA. Bila salah satu melewati 1.000 baris, dipecah, dan batas lima bagian butuh persetujuan owner.
- **Ketergantungan pada rencana CRM.** Bagian (b) menunggu CRM a dan b (router dan `chooseSender`) merge; perubahan di sana (misalnya urutan penangan) mengubah bagian ini. Rencana CRM sudah menjaga tempat untuk ADR-090 (`router.ts:234-238`).
- **Teks.** Teks lengkap ada di desain; bagian (b) dan (c) hanya merujuknya. Bila keadaan baru muncul, bagian itu berhenti dan meminta teks, tidak menulis sendiri.
- **Pesanan kasir menggantung.** Tamu memesan lewat WA dan tidak datang; pesanan menunggu di Counter. Sama dengan pesanan web bayar-di-kasir; tidak ada aturan kedaluwarsa baru selain jendela 2 jam untuk perintah order (keputusan 4).

## Keputusan PM ordering atas 14 pertanyaan (3 Nov 2026)

Jawaban lengkap di `servana-fase2/jawaban-order-wa.md`. Pertanyaan terbuka versi pertama rencana ini sudah dijawab dan menjadi keputusan; tidak ada yang tersisa di bawah kecuali satu konfirmasi.

1. **Bukti nomor.** Asal `wa_inbound` di luar `PROVEN_ORIGINS`; poin masuk seperti nomor yang diketik di web; tidak ada pemakaian poin atau voucher lewat pesanan WA; melihat poin atau menukar tetap perlu kode atau bukti CRM. R-WA-01 diubah begitu. Tersisa: PM CRM mengonfirmasi (spek 06 sempat menulis "setara OTP").
2. **Meja.** Di luar tahap ini: ambil sendiri dan makan di tempat tanpa meja, di toko dengan mode kasir.
3. **Nama pemesan.** Nama depan dari profil CRM; bila tidak ada, tanya sekali ("Atas nama siapa, Kak?"). Tanpa pushName. Pesan tambahan itu tidak dihitung dalam batas enam pesan.
4. **Kedaluwarsa.** Draf menganggur 30 menit. Pesanan kasir belum dibayar masih bisa di-BATAL, GANTI, atau TAMBAH selama 2 jam; sesudahnya perintah itu jatuh ke agen. (Angka ini bukan lagi asumsi B6; tetap konfigurasi.)
5. **Uji produksi.** Pesanan dari 087832132821 menjadi pesanan uji dan tidak sampai ESB. Pemetaan ESB diuji dengan adaptor palsu dan tes yang ada. Pesanan nyata ke ESB tidak diperlukan.
6. **Kata alergi dan bahan.** alergi, alergen, allergic, allergy, kandungan, bahan, gluten, laktosa, lactose, kacang, nut, halal, vegan, vegetarian, ditambah telur, egg, seafood, udang, susu, milk, kedelai, soy, gandum, wheat, MSG, babi, pork, alkohol. Jawaban: "Untuk alergi dan bahan, tanya staf kami". Selebihnya terjaring niat model.
7. **Nomor tamu di WA kabar dan kartu staf.** Nomor penuh, hanya untuk yang berhak melihat pesanan cabang.
8. **STAF saat order WA mati.** Tetap dikenali; mengabari staf atau memberi teks Q-ORD-05; bukan percakapan baru.
9. **Kuota habis dan draf berjalan.** Draf yang ada boleh diselesaikan dengan BENAR, BATAL, STAF tanpa model.
10. **Teks.** Seluruh teks order WA (31 keadaan, santai, formal, English) sudah ada di `servana-design/pesan/teks-balasan-wa.md`, bagian "Teks order WA". Bagian (b) dan (c) merujuknya sebagai fixture dan tidak menulis ulang.
11. **Tautan bayar.** Tautan struk pendek yang ada (`/order/<slug>/s/<kode>`, ADR-085); tidak ada tautan `/b/`.
12. **Izin.** Satu izin untuk pengaturan, nomor, dan kuota (bawaan Owner); kartu "Tamu minta staf" memakai izin pesanan cabang yang ada. Nama final di bagian (d).
13. **Bagian keenam.** Boleh: daftar siap-pakai (R-WA-18) menjadi PR sendiri bila bagian (e) melewati 1.000 baris.
14. **Dokumen.** Spek 01 dan 03 sudah diselaraskan ke 5.000 dan 80 persen; ROADMAP baris 184 dan 603 diperbarui di PR ini.

Tambahan dari PM: alias English CONFIRM, CHANGE, ADD, CANCEL, STAFF setara BENAR, GANTI, TAMBAH, BATAL, STAF (kata penuh, dengan syarat keadaan yang sama; tidak ada "yes"). Tiga pesan tak terpahami berturut-turut mengabari staf otomatis satu kali per percakapan. Kegagalan model sesaat tidak mengabari staf.

## Plan review

Satu kali tinjau terhadap koherensi, kelayakan, dan aturan `CLAUDE.md` yang disentuh.

1. **Koherensi.** Spek menulis "kanal `whatsapp`", padahal `channel` di kode adalah cara pesan; yang ditambah `orders.source`. Teks desain "Bayar di kasir ... langsung diteruskan sesuai kebijakan toko" tidak boleh dibaca sebagai dorongan ke ESB; K7 menang, dan kata "kasir" berarti Counter. R-WA-06 versi 5.000 mengganti angka 100 di jawaban PM; Q-ORD-27 ("10 persen") diganti 80 persen terpakai. R-WA-01 dan ADR-091 berbeda soal bukti nomor; rencana memilih yang lebih sempit dan menanyakannya.
2. **Kelayakan.** Awalnya agen dirancang menulis balasan. Itu membuat R-WA-12 bergantung pada prompt; diganti keluaran terketik dan templat server, yang juga membuat teks Inggris dan formal menjadi pekerjaan desain, bukan model. Pemrosesan di dalam permintaan webhook diganti antrean karena panggilan model tidak punya batas waktu yang terbukti (B2). Tautan bayar memakai tautan struk pendek yang ada setelah terbukti halaman status membuka Snap (`OrderStatusExperience.tsx:93-98`), jadi tidak ada tabel dan rute baru. Kuota memakai satu `UPDATE` bersyarat, bukan baca-lalu-tulis.
3. **Aturan `CLAUDE.md`.** Rupiah integer dan tidak ada float. Server Key Midtrans tidak menyentuh kode WA; kode WA tidak mengimpor Midtrans. Tidak ada status lunas dari tautan atau redirect. Idempotensi: webhook masuk, pembuatan pesanan, kabar staf, peringatan 80 persen, dan balasan punya kunci. Query berlingkup `merchant_id` dan `store_id`; saluran bersama menentukan merchant dari kode toko, tidak dari teks bebas. Peristiwa mentah tetap disimpan dengan redaksi. Tidak ada `nostro` di kode. Harga dan ketersediaan divalidasi ulang sebelum pesanan dan sebelum POS. Tes disebut untuk konversi mata uang, aturan kustomisasi, idempotensi, verifikasi pembayaran, dan pemetaan adaptor (pemetaan ESB tidak diubah; tes yang ada dijalankan untuk pesanan WA).
4. **Yang ditemukan dan berubah karena tinjauan.** (a) Perintah GANTI/TAMBAH semula membatalkan pesanan lama saat diketik; sekarang pesanan lama diganti atomik saat BENAR, sehingga tamu tidak kehilangan pesanan yang masih berlaku dan pesanan lama yang dibayar sementara itu tidak ditagih ulang. (b) Daftar pembaca `source` ditambahkan ke Research setelah ditemukan struk dan ulasan hanya menerima `web` dan `qr_table`. (c) Pengganda kuota dari percobaan ulang model dicegah dengan tanpa percobaan ulang otomatis dan pengembalian hitungan yang idempoten. (d) Jeda 2 sampai 5 detik dipindah dari OpenWA ke `run_after` pekerjaan kita supaya tidak bergantung pada pacing yang belum teruji (A6 CRM). (e) Bagian (b) ditandai bergantung pada CRM a dan b, dan perubahan `WaKind` dibatasi satu jenis baru tanpa mengubah aturan 1 sampai 5.
