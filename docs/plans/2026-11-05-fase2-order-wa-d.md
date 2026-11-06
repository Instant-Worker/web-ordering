# Order WhatsApp bagian (d): Studio dan staf (#764)

Rencana ini memecah bagian (d) dari `docs/plans/2026-11-03-fase2-order-wa.md` menjadi empat PR yang bisa ditinjau. Kartu produk: `docs/prd/ordering-fase-2.md` (ORD2-07).

## Problem

Bagian (a) sampai (c) sudah di main, semuanya mati bawaan: `wa_order_settings.enabled` hanya bisa diubah lewat basis data, kuota AI tidak terlihat siapa pun, tamu yang minta staf hanya menghasilkan satu WA ke staf, dan admin Servana tidak punya cara mereset kuota. Tanpa Studio, tidak ada merchant yang bisa menyalakan order lewat WhatsApp.

## Research

- Tabel yang sudah ada: `wa_order_settings` (`enabled`, `ai_enabled`, `tone`, `code_prefix`), `wa_staff_contacts` (per cabang), `wa_order_conversations` (`agent_state`, `needs_staff_since`, `last_guest_snippet`, `staff_notified_at`), `wa_ai_quota` dan `wa_ai_quota_events` (jenis `admin_reset` sudah disiapkan). Satu migrasi baru cukup: izin.
- Izin tersimpan di tabel `permissions` dan `role_permissions`; pola penambahannya ada di `db/migrations/0112_recon_level1.sql` (hanya peran sistem Owner yang menerima secara bawaan).
- Halaman Studio per merchant memakai `requireMerchant(slug)` lalu `hasPermission`; admin platform lewat `src/server/platform` dan `src/app/admin/(app)/platform/merchants/[slug]`.
- Desain di papan Figcraft, halaman «Fase 2»: «Studio HP: Pengaturan > WhatsApp (nomor, status, kuota AI, siap-pakai)», «Studio HP: Pengaturan > WhatsApp, tautan pesan dan QR per cabang», «Studio HP: tamu minta staf», «Servana Admin: reset kuota AI merchant», «Studio HP: saklar "Balas pesan tamu" dan angka di Ringkasan». Tautan hanya-lihat ada di `servana-design/figcraft-tautan.md`, bukan di repo ini.

## Principles that apply

`docs/principles/process.md` dan area auth/izin: tiap halaman dan aksi memeriksa izin sendiri; kueri berlingkup `merchant_id` (dan `store_id`); reset kuota hanya untuk admin platform dan ditulis ke `wa_ai_quota_events`. Teks untuk merchant dari kartu ORD2-06 dan papan desain, tanpa menulis ulang. Studio memakai pola kartu dan kelas yang ada; tangkapan layar 390 px wajib di tiap PR yang menyentuh layar. Tanpa pembayaran gateway.

## Desain (Figcraft)

Frame di atas, halaman «Fase 2». Bagian (e) memegang nomor pengirim, status tujuh keadaan, dan daftar siap-pakai pada papan yang sama; PR di sini hanya membangun bagian yang bukan milik (e).

## Units

| PR | Isi | Perkiraan baris |
| --- | --- | --- |
| d1 | Migrasi `0134` (izin `wa_order.manage`, bawaan Owner). Layanan `src/server/order/wa/settings.ts` (baca, simpan saklar order, saklar AI, nada, awalan kode toko, nomor staf per cabang; semua tervalidasi dan berlingkup merchant). Halaman Studio Pengaturan > WhatsApp: saklar, nada, nomor staf per cabang, tautan `wa.me` dengan kode toko per cabang. Item navigasi. Tes izin dan isolasi merchant. | 700 |
| d2 | Kuota: kartu sisa kuota di halaman d1 dengan tiga keadaan (normal, hampir habis di 80 persen, habis) memakai teks PM dari kartu ORD2-06; banner di Studio saat hampir habis atau habis; reset kuota oleh admin platform di halaman merchant (hanya admin platform, menulis `admin_reset`, menaikkan `reset_seq`, mengosongkan `warned_at`). Tes reset, isolasi, dan peran. | 600 |
| d3 | Kartu "Tamu minta staf" di Hari ini (nomor tamu penuh untuk yang berhak melihat pesanan cabang, 80 karakter pesan terakhir, tombol WhatsApp, "Kembalikan ke agen"); aksi kembalikan menghapus `last_guest_snippet` dan membuka kunci kabar staf. Tes izin cabang dan kembali ke agen. | 600 |
| d4 | Baris ringkasan harian untuk percakapan yang gagal atau dipegang staf (ditunda dari bagian (c), disetujui PM): hitungan saja, tanpa isi pesan. Tes ringkasan. | 300 |

Urutan: d1, lalu d2 dan d3 (bebas satu sama lain, keduanya memakai izin d1), lalu d4. Migrasi hanya di d1.

## Definition of Done

- Merchant dengan izin bisa menyalakan dan mematikan order dan AI dari Studio; tanpa izin halaman 404 dan aksi ditolak.
- Kuota hampir habis dan habis terlihat di Studio dengan teks PM; hanya admin platform yang mereset, dan reset tercatat.
- Staf melihat dan mengembalikan percakapan yang menunggu; tidak ada riwayat percakapan di layar.
- Ringkasan harian menyebut jumlah percakapan yang menunggu staf.
- PRD ORD2-07, ROADMAP, dan ADR-090 diperbarui bersama tiap PR.

## Verification

`npm run check`; tes DB untuk izin dan isolasi (merchant A tidak bisa mengubah atau membaca merchant B); tangkapan layar 390 px per layar; tes penjaga satu pintu keluar tetap lulus (Studio tidak mengirim pesan WhatsApp sendiri).

## Rollout

Mati bawaan: `enabled` tetap false sampai merchant menyalakannya, dan model butuh `AI_ORDER_MODEL`. Sebelum menyalakan model: ukur ukuran potret menu pada menu asli dan jalankan set evaluasi 40 kalimat dengan kunci asli (catatan review #860). Tidak ada perubahan jalur pembayaran.

### Menjalankan set evaluasi 40 kalimat

Di kontainer server (env produksi sudah terpasang), buat berkas `kalimat.txt` (satu kalimat per baris, atau array JSON) lalu jalankan `npx tsx scripts/wa-order-eval.mts --store <kode toko> --merchant <slug merchant> --in kalimat.txt > hasil.jsonl`. Skrip memuat menu cabang seperti pesan masuk WhatsApp memuatnya dan memanggil lapisan model langsung: tidak ada pesan WhatsApp terkirim, tidak ada pesanan tertulis, kuota `wa_ai_quota` tidak berkurang (tetapi tiap kalimat memakai token sungguhan). Baris pertama `{"model_configured":true|false}` memberi tahu apakah model aktif tanpa menampilkan env. Tiap baris berikutnya berisi kalimat, intent, bahasa, baris pesanan (nama dish, qty, pilihan), status `ok`/`unclear`/`failed`, latensi, dan token; baris terakhir ringkasan (jumlah, rata-rata dan p95 latensi, total token). Kunci API, URL dasar, dan nilai env tidak pernah dicetak; galat disunting.

## Plan review

1. **Cabang bawaan.** Rencana induk menyebut cabang bawaan di pengaturan. Percakapan memilih cabang dari kode toko atau daftar bernomor, jadi cabang bawaan menambah aturan baru di mesin percakapan. Tidak dibangun di (d); dicatat sebagai pertanyaan terbuka untuk PM ordering.
2. **Saklar tautan bayar (K2).** Tautan Snap tetap hanya sandbox dan sudah dijaga `effectiveTiming`; tidak ada saklar baru di Studio.
3. **Nomor pengirim dan daftar siap-pakai** milik bagian (e), meski tampil di papan yang sama.
4. **Izin.** Satu izin `wa_order.manage` untuk pengaturan, nomor staf, dan kuota (keputusan PM 12). Kartu "Tamu minta staf" memakai izin pesanan cabang yang ada. Reset kuota bukan izin merchant sama sekali.
