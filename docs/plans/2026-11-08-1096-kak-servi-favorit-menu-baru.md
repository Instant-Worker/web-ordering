# Favorit dan «coba menu baru» Kak Servi, ROB-05f (#1096)

## Problem

Mesin tawaran Kak Servi (ROB-05a sampai 05e, 05g) hanya memakai data toko: aturan pasangan, pesanan semua tamu, jam, keranjang. Tamu yang sering kembali tidak diingat, dan menu yang baru ditambahkan tidak pernah diperkenalkan kepada mereka. Kartu ROB-05f meminta dua cara dari riwayat tamu itu sendiri: menu favorit, dan «coba menu baru». Riwayat adalah data pribadi (UU PDP): keputusan ADR-107 dan ADR-091 menyebut bahwa nomor yang hanya diketik bukan bukti, dan personalisasi dari riwayat butuh nomor yang sudah dibuktikan dengan kode. Yang menyadari: tamu yang kembali (tawaran yang relevan) dan merchant (nilai pesanan yang bisa diukur di laporan Hasil).

## Research

- Identitas tamu: sesi tamu di cookie `servana_member` (`src/server/order/loyalty.ts`, `loyalty-http.ts`) dibaca `readGuestSession` (`src/server/crm/guest.ts`) dan punya `verified`; sesi berakhir di «Bukan saya» (`signOutGuest` memanggil `endGuestSession`) atau setelah 14 hari. `memberIdForPhone` menautkan nomor ke anggota merchant itu.
- WhatsApp: percakapan membawa `conv.peer` (nomor +62). Pesan masuk bukan bukti nomor (ADR-091), tetapi `crm_identities.verified_at` terisi bila nomor itu pernah dibuktikan dengan kode (`markPhoneVerified`). Balasan hanya ke nomor itu sendiri.
- Riwayat: `crm_orders` (`customer_id`, `store_id`, `counted_spend`) dan `crm_order_items` (`depth = 0` = menu utama). Pekerjaan afinitas (`computeAffinities`, `src/server/crm/recommendations.ts`) memakai `counted_spend > 0` untuk pesanan yang dihitung; kita memakai aturan yang sama supaya pesanan uji dan batal tidak ikut.
- `dishes.created_at` ada (`0001`); katalog `loadCatalog` tidak memuatnya, jadi «baru» dibaca langsung dari tabel `dishes` berskop merchant.
- Cara `favourite` sudah dicadangkan di CHECK `robot_settings.offer_ways_off` dan `robot_offer_log.way` (0150); `newdish` belum, jadi migrasi 0158.
- Pola cara yang sudah merge: `offers.ts` (kandidat, `WAYS_BY_LEVEL`, `eligible`, templat), `offer-service.ts` (`prepare`, `offerForWeb`, `show`), `settings.ts` (`BUILT_WAYS`), `waysForArm` (inti hanya complement/together/context, jadi cara baru otomatis hanya lengan penuh), tab Aturan tawaran.

## Principles that apply

`process.md`: jalur berisiko (migrasi, data pelanggan), jadi rencana ini. `data-security.md` D1 (kueri berskop `merchant_id`, `store_id`), D2 (migrasi baru, bukan edit), D9 (migrasi tidak mengubah apa yang sudah dilihat tamu merchant lama: dua cara baru mulai mati untuk merchant yang sudah menyimpan aturan). ADR-107 (aturan keras tawaran, identitas, data hash untuk pihak ketiga), ADR-091 (nomor diketik bukan bukti), ADR-108. CLAUDE.md (rupiah bulat, harga dari DB). `AGENTS.md` (gerak/state): tidak ada komponen baru; kartu tawaran biasa tetap memakai kartu chat yang ada dengan tombol «Tidak, terima kasih» dan «Tawaran ini tidak pas». Teks mengikuti `docs/CONTENT_STANDARDS.md`: tidak ada klaim rasa, bahan, atau kepopuleran; «sering pesan» benar karena dihitung dari pesanan tamu itu.

## Desain (Figcraft)

Tanpa layar baru. Tawaran tampil sebagai kartu menu biasa dengan teks dari server. Teks adalah teks rekayasa sampai papan desain menulisnya (pola ROB-05g). Studio: dua kotak centang di tab Aturan tawaran.

## Keputusan yang diambil (jalan paling konservatif; owner mendelegasikan ke praktik terbaik)

| Hal | Keputusan | Asumsi? |
| --- | --- | --- |
| Siapa terverifikasi | Web: sesi `servana_member` yang `verified`. WhatsApp: nomor berstatus `verified_at`. Selain itu tidak ada kueri riwayat sama sekali. | Tidak |
| Teman semeja | Riwayat dibuka oleh cookie anggota di perangkat tamu itu, bukan oleh sesi obrolan atau QR meja. Tamu lain di meja yang sama tanpa cookie itu tidak mendapat apa pun. | Tidak |
| Definisi favorit | Menu utama yang dipesan di sedikitnya 2 pesanan berbeda di cabang ini dalam 180 hari terakhir; urut jumlah pesanan lalu terbaru. | Ya: ambang 2, 180 hari, hanya cabang ini |
| Definisi menu baru | `created_at` dalam 30 hari terakhir dan setelah pesanan pertama tamu itu di merchant, belum pernah dipesan tamu itu di cabang mana pun; tamu tanpa pesanan tidak mendapat «baru». | Ya: 30 hari |
| Lengan dan tingkat | Hanya tingkat Aktif dan lengan penuh (kartu tidak menentukan lain). | Ya |
| Saklar | `favourite` dan `newdish` di `offer_ways_off`; merchant yang sudah menyimpan aturan memulai dengan keduanya mati. | Tidak |
| Urutan | Setelah paket dan naik ukuran, sebelum «sering dipesan bareng» dan konteks jam; favorit sebelum menu baru. | Ya |
| Teks | Templat tetap per nada, hanya nama dan harga. Tanpa jumlah atau tanggal riwayat. | Tidak |
| Log | `robot_offer_log` dengan hash berkunci sesi seperti cara lain; tidak ada nomor, ID pelanggan, atau teks tamu. | Tidak |
| Ajakan verifikasi di chat | Tidak dibangun. Tamu yang belum terverifikasi tidak mendapat tawaran ini. | Ya |
| WhatsApp | Ikut (mesin sama), hanya untuk nomor yang pernah terverifikasi; menu dengan pilihan wajib tidak ditawarkan sebagai tambahan polos (aturan 05g). | Ya |

## Units

1. **Migrasi 0158**: CHECK `offer_ways_off` dan `robot_offer_log.way` menerima `newdish`; merchant yang sudah punya baris `robot_settings` mulai dengan `favourite` dan `newdish` mati. Tanpa perubahan `types.ts`.
2. **Riwayat tamu terverifikasi** (`src/server/robot/guest-history.ts`): `verifiedCustomerOfSession`, `verifiedCustomerOfPhone`, `guestDishes`. Tes: `tests/robot-favourite-newdish.test.ts`.
3. **Mesin**: `OfferWay` + `newdish`, `favouriteCandidates`, `newDishCandidates`, templat di `offerAsk`, `WAYS_BY_LEVEL.active`; `OfferRequest.verifiedCustomer` (callback sisi server, dipanggil hanya bila cara itu boleh jalan di lengan itu); `BUILT_WAYS`, `CHAT_OFFER_WAYS`. Tes: `tests/robot-offers.test.ts`, `tests/robot-favourite-newdish.test.ts`.
4. **Sambungan**: route `POST /order/<slug>/kak-servi/offer` memberi callback dari cookie `servana_member`; percakapan WhatsApp dari `conv.peer`. Tes: `tests/kak-servi-offer-route.test.ts`.
5. **Studio dan chat**: dua kotak centang dengan petunjuk, kartu chat tidak berubah (tes DOM: teks server, tanpa baris alasan, «tidak pas» melaporkan `favourite`). Tes: `tests/robot-settings.test.ts`, `tests/kak-servi-chat-dom.test.ts`.
6. **Dokumen**: kartu ROB-05f, ROADMAP, ADR-107, plan ini. Tidak ada event telemetri baru (`robot_offers_saved` sudah mencakup simpan aturan).

## Definition of Done

- [ ] Tamu tanpa sesi terverifikasi (anonim, nomor diketik, «Bukan saya», kedaluwarsa, merchant lain): tidak ada tawaran dan callback tidak membaca pesanan.
- [ ] Favorit dan menu baru hanya dari pesanan yang dihitung milik pelanggan itu, berskop merchant dan cabang; pesanan merchant lain tidak terbaca.
- [ ] Aturan keras tetap: satu tawaran per giliran, dua per percakapan, tidak setelah «tidak», menu habis atau di luar jadwal atau kategori yang dikecualikan tidak ditawarkan, harga rupiah bulat dari DB.
- [ ] Hanya tingkat Aktif, lengan penuh, dan saklar nyala; merchant lama mulai mati.
- [ ] Log tanpa nomor atau ID pelanggan.

## Verification

`npx tsc --noEmit`, `npx eslint`, `TEST_DATABASE_URL=... npx vitest run tests/robot tests/kak-servi tests/wa-` dan seluruh suite. Tidak ada pesan WhatsApp sungguhan.

## Rollout

Migrasi 0158 aditif (CHECK diperlebar, dua nilai ditambahkan ke daftar mati merchant yang sudah menyimpan aturan); jalankan sebelum kode. Merchant tanpa baris pengaturan tidak berubah (tingkat tawaran mati). Mundur: matikan dua kotak centang; CHECK dibiarkan. Keputusan owner yang tersisa: apakah Nostro mencentang dua cara ini, dan apakah perlu ajakan masuk dengan kode di chat.

## Plan review

- Memakai `crm_customer_affinities` (skor terhitung) ditolak: dihitung berkala, jadi pesanan terbaru tidak ikut, dan skornya bercampur dengan sinyal klik; hitungan langsung dari pesanan yang dihitung lebih jelas dan murah dengan indeks `crm_orders_store_customer`.
- Callback `verifiedCustomer` dipilih daripada ID pelanggan di `OfferRequest`: pemanggilan hanya terjadi bila cara itu boleh jalan (lengan penuh, tingkat Aktif, saklar nyala), dan tidak ada jalur bagi data dari browser untuk menamai tamu.
- WhatsApp tanpa syarat verifikasi ditolak: nomor yang hanya mengirim pesan belum terbukti (ADR-091).
