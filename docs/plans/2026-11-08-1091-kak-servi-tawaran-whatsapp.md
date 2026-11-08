# Tawaran Kak Servi dan nama Karakter di WhatsApp, ROB-05g (#1091)

## Problem

Tawaran Kak Servi (ROB-05a sampai 05e) baru jalan di chat web. Di jalur pesan WhatsApp tamu menulis pesanan, membaca ringkasan, lalu membalas BENAR; tidak ada tawaran, nama robot tidak muncul di sapaan, dan nomor WhatsApp tidak masuk pembagian acak, sehingga laporan Hasil (ROB-06b) hanya mengukur tamu web. Kartu ROB-05g meminta mesin yang sama dipakai di WhatsApp tanpa mengubah BENAR, GANTI, TAMBAH, STAF. Yang menyadari: tamu WhatsApp (satu tawaran di bawah ringkasan) dan merchant (nilai pesanan yang bisa diukur di dua kanal).

## Research

- Ringkasan dibuat di `summarise()` (`src/server/order/wa/conversation.ts`) setelah `applyWaLines` memeriksa harga dan stok; draf `awaiting_confirm` membawa `version`, dan BENAR hanya berlaku untuk versi itu (`confirmWaDraft`, `draft.ts`). Tawaran yang mengubah baris harus lewat `applyWaLines` lagi supaya ringkasan baru yang dikonfirmasi.
- Mesin tawaran: `offerForWeb` di `src/server/robot/offer-service.ts` sudah memakai `subjectHash(channel, ...)`, `assignArm(... channel)` dan `robot_offer_log.channel` dengan nilai `'wa'` yang diizinkan sejak migrasi 0150 dan 0153. Yang web-only: `isWebEnabled(store)`, `subjectHash("web", ...)`, `channel: "web"` di log, dan teks "Kalau tidak, lanjut saja" yang mengandalkan tombol.
- Kata YA adalah kata CRM (`keywords.ts`, `answerYes` meminta izin promo dari struk). Router hanya mengirim perintah order, teks lain, dan angka ke `claimInbound` (`router.ts`); YA tidak pernah sampai ke percakapan.
- `GuestOrderInput.robotArmAssignmentId` sudah ada dan `placeGuestOrder` menandai pesanan non-uji (`stampOrderArm`); jalur WhatsApp tidak mengisinya.
- Sapaan `sapa` tidak menyebut nama robot (PRD ROB-01: "teks WhatsApp belum memakai nama robot").
- Tes yang ada: `tests/wa-order-conversation.test.ts` (percakapan), `tests/robot-offer-service.test.ts`, `tests/robot-arms.test.ts`, `tests/wa-consent-yes.test.ts` (YA milik CRM).

## Principles that apply

`process.md`: jalur berisiko (migrasi, `src/server/order`), jadi rencana ini. ADR-107 (aturan keras: satu tawaran per giliran, dua per percakapan, tidak ada setelah «tidak», harga dari DB, promo hanya dengan izin CRM; tawaran memakai templat), ADR-108 (guardrail jalan sebelum pembaca, tawaran hanya setelah pesanan terbaca), ADR-090 (pembaca tidak menulis teks; BENAR hanya untuk total yang dibaca tamu), CLAUDE.md (kueri berskop `merchant_id` dan `store_id`, rupiah bulat, tidak ada WhatsApp sungguhan dari tes). Teks pengguna mengikuti `docs/CONTENT_STANDARDS.md`.

## Desain (Figcraft)

Tanpa layar baru. Teks WhatsApp tawaran dan sapaan adalah teks rekayasa sampai papan desain "Teks order WA" menulisnya (pola yang sama dengan `tidakdikenal`). Studio: satu kotak centang di tab Aturan tawaran.

## Units

1. **Saklar dan penyimpanan** (migrasi 0157): `robot_settings.wa_enabled` (bawaan mati) dan `wa_order_conversations.pending_offer` (jsonb). Saklar membuat nama Karakter muncul di sapaan dan tawaran boleh muncul; tanpa saklar semua teks WhatsApp tetap seperti sekarang, jadi deploy tidak mengubah pesan nyata ke tamu. `getRobotSettings.waEnabled`, `saveWaEnabled`, kotak centang di tab Aturan tawaran. Tes: `tests/robot-settings.test.ts`.
2. **Mesin untuk dua kanal**: `OfferRequest.via` (`web` bawaan, `wa`), `offerForWa`, `armForWa`, `recordOfferEvent(via)`. Di WhatsApp: saklar merchant menggantikan saklar web cabang, tanpa pertanyaan jumlah orang (jawabannya angka telanjang, yang dibaca percakapan untuk pertanyaannya sendiri), «tidak» disimpan di log (`declined` menghentikan tawaran berikutnya dalam 24 jam), menu dengan pilihan wajib tidak ditawarkan sebagai tambahan polos. Teks: `waOfferText` (ask yang sama, lalu «Balas YA kalau mau, atau TIDAK»); `offerText` web tidak berubah. Tes: `tests/robot-offers.test.ts`, `tests/robot-wa-offers.test.ts`.
3. **Percakapan**: tawaran ditempel di pesan ringkasan itu sendiri (satu pesan, tidak bisa tiba terbalik, tidak menambah jawaban harian); `pending_offer` menyimpan id tawaran, versi draf dan aksi bertipe. Pesan berikutnya YA (atau iya, mau, boleh) menerapkan lewat `applyWaLines` dan menulis ringkasan baru; TIDAK mencatat `declined` dan mengatakan ringkasan tetap sama; pesan lain, BENAR termasuk, membiarkan tawaran lewat. `claimInbound` membawa YA ke percakapan hanya bila ada tawaran menunggu di bawah draf terbuka; YA lain tetap milik CRM. Tes: `tests/wa-order-offers.test.ts`.
4. **Lengan dan pesanan**: nomor ditetapkan sekali di `summarise` sebelum tawaran apa pun (kanal `wa`), pembanding tidak mendapat tawaran, dan BENAR membawa id penetapan ke `placeGuestOrder` sehingga `orders.robot_arm` dan `robot_assignment_id` terisi (laporan Hasil sudah menghitung semua kanal). Tes: `tests/wa-order-offers.test.ts`.
5. **Dokumen**: kartu ROB-05g, ROADMAP, ADR-107, TELEMETRY (`robot_wa_saved`).

## Definition of Done

- [ ] Saklar mati: sapaan dan ringkasan sama persis dengan sebelumnya; tidak ada baris log atau penetapan.
- [ ] Saklar nyala: sapaan menyebut nama Karakter; ringkasan membawa paling banyak satu tawaran, paling banyak dua per percakapan, tidak ada setelah TIDAK, tidak untuk pembanding.
- [ ] YA menambah atau menukar baris dan menulis ringkasan baru yang dikonfirmasi BENAR; TIDAK dan BENAR tidak mengubah draf; YA tanpa tawaran tetap kata CRM.
- [ ] Harga dari DB (rupiah bulat), kueri berskop merchant dan cabang, log `channel = 'wa'` dengan hash berkunci, tanpa nomor atau teks tamu.
- [ ] Pesanan WhatsApp membawa lengan dan id penetapan; nomor uji tidak.

## Verification

`npx tsc --noEmit`, `npx eslint`, `TEST_DATABASE_URL=... npx vitest run tests/robot tests/kak-servi tests/wa-` dan seluruh suite. Tidak ada pesan WhatsApp sungguhan: tes memakai pengirim tiruan.

## Rollout

Migrasi 0157 aditif (kolom dengan bawaan, kolom boleh kosong); jalankan sebelum kode. Saklar mati, jadi tidak ada perubahan perilaku sampai merchant mencentangnya. Keputusan owner yang tersisa: apakah Nostro menyalakannya, dan teks akhir dari papan desain. Mundur: matikan saklar; kolom dibiarkan.

## Plan review

- Tawaran sebagai pesan terpisah ditolak: dua pesan dengan `run_after` sama bisa tiba terbalik (`sendDue` mengurutkan hanya menurut `run_after`) dan tawaran akan menambah hitungan balasan harian; satu pesan menghindari keduanya.
- YA/TIDAK saja berisiko bertabrakan dengan "oke" yang berarti "pesanan benar": "oke", "ok" dan "sip" sengaja tidak dianggap YA.
- Pertanyaan jumlah orang tidak dibawa: jawabannya angka telanjang dan `claimInbound` hanya mengambil angka bila `awaiting` terisi, yang butuh migrasi batas `awaiting`. Dicatat sebagai belum.
- Lengan penuh di WhatsApp memakai cara yang sama dengan web kecuali jumlah orang; laporan Hasil menggabungkan kanal, jadi perbedaan itu dicatat di kartu.
