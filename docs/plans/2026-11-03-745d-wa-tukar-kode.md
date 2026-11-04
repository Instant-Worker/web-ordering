# TUKAR, LANJUT, kode tukar WhatsApp, dan pencarian nomor di Counter (#745, bagian d)

Lanjutan `docs/plans/2026-11-03-fase2-crm-wa.md` (ADR-091, bagian d). Belum ada kode; menunggu konfirmasi PM CRM. Teks mengikuti `servana-design/pesan/teks-balasan-wa.md`; tidak ada teks baru yang dikarang.

## Problem

Tamu belum bisa menukar poin dari WhatsApp. Setelah bagian ini tamu mengirim TUKAR, memilih angka, membalas LANJUT, lalu mendapat kode 15 menit. Kasir mencari nomor HP tamu di Counter, melihat kode aktif beserta hadiahnya, dan memakainya; poin berkurang saat itu, bukan saat kode dibuat. Kolom kode manual tetap ada sebagai cadangan bila tamu tidak mau menyebut nomor.

## Research

- `redeemReward` (`src/server/crm/vouchers.ts`) memotong poin saat voucher terbit, jadi tidak dipakai ulang (D3, koreksi PM CRM 3 Nov).
- `counter_member_proofs.method` hanya `code` dan `member_qr`; pelebaran mengikuti pola 0101/0102 (NOT VALID lalu VALIDATE). Kode Counter ada di `src/server/counter/member.ts` dan `member-holds.ts`; jalur reward #403 dan `whatWouldRefuse` (ADR-077) dipakai ulang.
- Router bagian (c) sudah punya `whatsapp_chat_states` (kind hanya `pick_merchant_*`) dan penanda `REPLY_OPTIONS.redeem=false`; bagian ini membalik penanda itu dan menambah TUKAR/LANJUT ke teks BANTUAN dan POIN.
- Nomor migrasi dicek 3 Nov: main berhenti di 0118; PR terbuka memakai 0112 (#758), 0116 (#765), 0119 (#790, bagian c), 0128 (#778). Bebas: 0120 sampai 0127.

## Principles that apply

`process.md` (jalur berisiko: migrasi, poin, Counter; rencana, PR di bawah 1.000 baris, CODEOWNERS); `testing.md` T1 sampai T6; `data-security.md` (kode tidak masuk log atau `whatsapp_inbound_events`); CLAUDE.md (idempotensi, `merchant_id`, validasi batas, rupiah/poin integer).

## Desain (Figcraft)

Layar Counter (hasil pencarian nomor dengan kode aktif; kolom kode cadangan) belum dirancang (asumsi A8, pertanyaan 9 sudah dijawab PM: pencarian nomor jalur utama). Perlu satu layar dari desainer sebelum unit 3. Teks WA: sudah ada.

## Units

1. **Migrasi dan tabel kode (jalur data).** 0120: lebarkan CHECK `whatsapp_chat_states.kind` dengan `pick_reward`, `confirm_redeem`, `redeem_warned`; buat `crm_wa_redeem_codes` (kolom dan indeks unik parsial satu kode aktif per (merchant, pelanggan) sesuai rencana induk). 0121: CHECK `counter_member_proofs.method` + `wa_code` NOT VALID; 0122: VALIDATE. Tes: migrasi pada DB bersih, `db:types` tanpa selisih.
2. **TUKAR dan LANJUT di router.** `pick_reward` (maks 5 hadiah terjangkau, 10 menit, sekali pakai), `confirm_redeem`, LANJUT membuat kode dalam satu transaksi (kunci baris pelanggan, validasi ulang hadiah dan saldo tanpa memotong, batalkan kode lama). LANJUT ganda: satu kode. TUKAR saat ada kode aktif menampilkan peringatan (kode, sisa menit; kind `redeem_warned`) dan TUKAR kedua membuka daftar (Q-CRM-22, S20, jawaban PM CRM di #813). Mode stempel tanpa kode (D5). Tes: idempotensi, balapan, saldo berubah di tengah jalan, hadiah habis, kedaluwarsa, privasi.
3. **Counter.** Pencarian nomor HP menampilkan kode aktif dan hadiahnya; pakai kode memakai bukti `wa_code` lewat jalur reward #403, memotong poin sekali di bawah kunci baris dan kunci perintah (ADR-057), menandai `used_at`. Kolom kode manual sebagai cadangan. Tolak kode kedaluwarsa, terpakai, atau batal dengan kalimat berbeda. Tes: pakai ganda, perintah diulang, merchant lain tidak bisa memakai.
4. **Baris struk "Balas POIN"** hanya bila bagian (e) sudah memeriksa titik rakit struk; bila belum, ikut (e), bukan (d).
5. Pembaruan ADR-091 (catatan bagian d), pembalikan `REPLY_OPTIONS.redeem`, `tests/loyalty-privacy-guard.test.ts`.

## Syarat PM CRM (disetujui 3 Nov)

PM CRM menyetujui rencana ini dengan syarat berikut. Semuanya mengikat unit di atas.

1. Poin hanya berkurang saat kode dipakai di Counter, dengan saldo dicek ulang saat itu. Membuat kode tidak mengubah poin.
2. Satu kode aktif per tamu per merchant. Kode baru membatalkan yang lama.
3. Mode stempel tidak mendapat kode.
4. TUKAR menampilkan daftar 5 hadiah terjangkau, kedaluwarsa 10 menit, sekali pakai.
5. LANJUT hanya milik nomor pengirim (peer) yang membuka daftar.
6. Migrasi 0120 sampai 0122 dicek ulang terhadap main sebelum merge.
7. (d2) Counter memakai board desainer `f2-counter-tukar`: kode aktif tampil di hasil cari nomor HP, tombol "Pakai tukar ini" dengan 2 ketukan dan saldo dicek ulang, keadaan "Poin berubah" dan "Kode berakhir". Tanpa panel baru. Ini menggantikan pertanyaan layar di bawah.
8. Baris struk "Balas POIN" dan "Balas YA" ditunda ke bagian (e); (d) tidak menyentuh struk (unit 4 dicoret).

**Pembagian PR.** (d1) sisi WhatsApp dan data (unit 1 dan 2) dan (d2) Counter (unit 3) dibuka dari main setelah #790 merge, bukan ditumpuk di atas #790. Kode (d) belum dimulai.

## Ukuran dan migrasi

Sekitar 450 baris sesuai rencana induk, kemungkinan 600 sampai 750 karena layar Counter; tetap di bawah 1.000. Disarankan dua PR bertumpuk: (1+2) sisi WhatsApp dan data, lalu (3) Counter. Migrasi: 0120, 0121, 0122. Bagian (e) kemudian memakai 0123 dan 0124 (hindari 0128 milik #778); periksa ulang main dan PR terbuka sebelum menulis.

## Definition of Done

- [ ] LANJUT dua kali menghasilkan satu kode; kode baru membatalkan yang lama.
- [ ] Poin tidak berubah saat kode dibuat; berubah tepat sekali saat dipakai di kasir.
- [ ] Kode kedaluwarsa, terpakai, dan batal ditolak dengan kalimat berbeda.
- [ ] Mode stempel tidak mendapat kode.
- [ ] Kasir menemukan kode aktif lewat nomor HP; kolom kode manual berfungsi sebagai cadangan.
- [ ] Kode tidak ada di log atau `whatsapp_inbound_events`.

## Pertanyaan untuk PM CRM

1. Rencana ini disetujui? 2. Layar Counter: cukup baris kode aktif di hasil pencarian nomor, atau panel terpisah? (Desainer.) 3. Boleh baris "Balas POIN" menunggu bagian (e)?
