# Kirim promo "WhatsApp dan email" dan kolom kanal di Pesan otomatis (#540)

## Problem

Sisa #540 setelah #685: (1) daftar pesan di layar Pesan otomatis belum menunjukkan lewat kanal apa tiap pesan dikirim; (2) Kirim promo hanya punya WhatsApp atau Email, belum "WhatsApp dan email" dalam satu kiriman. Aturan PM CRM: dihitung satu promo untuk batas 1 per pelanggan per 7 hari (ADR-082), teks sama, voucher dibuat sekali dan dipakai kedua kanal, hasil jujur per kanal ("WhatsApp terkirim 180, email terkirim 95") termasuk yang dilewati dan alasannya, semua aturan yang ada tetap berlaku. Yang melihat: owner di Studio › Kirim pesan, tamu di WhatsApp dan kotak masuknya.

## Research

- Satu kampanye punya satu `template_id`, jadi satu kanal (`src/server/crm/quick-promo.ts`, `createQuickPromo`; `messaging.ts` `runDueCampaigns`). `enqueueMessage` memutuskan satu pesan per tamu: kunci `campaign:<id>:<customer>`.
- Batas promo: `hadRecentPromo` tidak memfilter kanal, jadi pesan kedua dari kampanye yang sama akan menahan dirinya sendiri (`promo_cap`). Harus dikecualikan per kampanye.
- Voucher: `enqueueMessage` menerbitkan voucher per pesan; dua pesan = dua kode. Pembatalan (`cancelCampaign`), kedaluwarsa (`expireStalePromos`) dan penahanan di dispatcher membatalkan voucher sebuah pesan; dengan voucher bersama, pembatalan satu pesan mematikan kode yang masih dibawa pesan lain.
- Grup pembanding: `drawCampaignHoldout` menulis satu baris `holdout` per tamu; loop kirim memakai kunci yang sama, jadi untuk dua kanal tamu yang ditahan akan tetap menerima pesan email.
- Hasil: `campaignReport` menghitung `countAll` per pesan, `listCampaigns` menjumlah pesan semua kanal, `promoSendState` menghitung pesan; semuanya dobel untuk tamu dengan dua pesan.
- Kolom kanal: `crm_messages.channel` sudah ada. Layar Pesan otomatis hanya punya saklar (`AutomationSwitches`), belum ada daftar pesan.
- Nomor: main di migrasi 0111 dan ADR-085; PR terbuka #741 dan #740 memakai 0107 sampai 0110 dan ADR-086, ADR-087. Ambil 0111 dan ADR-088.

## Principles that apply

`data-security.md` (query berlingkup merchant, daftar pesan menyebut pelanggan jadi hanya untuk staf semua cabang), `code.md`, `testing.md` T1 sampai T4 (uji PostgreSQL, guard diuji dengan merusaknya), `frontend.md` (ikon dekoratif, kata membawa makna, tabel dengan `th scope`), CLAUDE.md: idempotensi pengiriman, bawaan hanya untuk merchant baru (tidak ada yang berubah untuk merchant lama).

## Units

1. **Data dan penghitungan**: migrasi 0111 (`crm_campaigns.email_template_id`), `channel: "both"` di `eligibleRows` dan `promoAudience` (orang dihitung sekali, plus hitungan per kanal), `hadRecentPromo` mengecualikan kampanye sendiri. Uji: batas lintas kanal dua arah, hitungan.
2. **Kirim dan hasil**: `runDueCampaigns` mengantre dua pesan per tamu (kunci `:email`), satu grup pembanding, satu voucher (`reuseVoucherId`, `voidUnusedVouchers`), laporan per tamu, hasil per kanal. Uji: voucher, grup pembanding, idempoten, pembatalan, hasil jujur.
3. **Layar Kirim promo**: chip "WhatsApp dan email", hitungan dan dua pratinjau, "Kirim lagi" lewat kedua kanal, hasil per kanal di Kirim pesan. Uji DOM.
4. **Kolom kanal di Pesan otomatis**: `listAutomationMessages` dan tabel "Pesan terkirim terakhir". Uji: kanal tercatat, isolasi merchant dan pelanggan uji, ikon dan kata.
5. **Docs**: ADR-088, ROADMAP, GLOSSARY.

## Definition of Done

- [ ] Kirim promo punya pilihan "WhatsApp dan email"; tamu tanpa izin satu kanal hanya dapat kanal lain, tanpa izin keduanya dilewati dengan alasan.
- [ ] Satu promo untuk batas 7 hari, dua arah; pesan kedua tidak menahan dirinya sendiri.
- [ ] Satu voucher, kode sama di kedua kanal; tidak mati bila satu pesan dibatalkan sedang yang lain jalan.
- [ ] Hasil per kanal dan alasan yang dilewati; hitungan orang tidak dobel.
- [ ] Kirim ulang atau tick ulang tidak menggandakan pesan, voucher, atau pengiriman.
- [ ] Kolom kanal tampil di Pesan otomatis, read-only, dari `crm_messages.channel`.

## Verification

`npx tsc --noEmit`, `npx eslint`, `TEST_DATABASE_URL=… npx vitest run` (semua suite, PostgreSQL pribadi), guard diuji dengan merusak aturannya (cap, voucher bersama, grup pembanding, pembatalan). Tidak ada email atau WhatsApp nyata dikirim: pengirim adalah perekam.

## Rollout

Migrasi 0111 aditif (kolom nullable), berjalan saat start (ADR-031). Tanpa env baru. Promo lama tidak berubah. Rollback lewat revert PR; kolom tetap, kode lama mengabaikannya.

## Plan review

Satu kali tinjau: (1) bila hanya salah satu kanal yang tersambung, "WhatsApp dan email" ditolak (bukan dikirim lewat satu kanal) karena layar menjanjikan keduanya. (2) Grup pembanding satu untuk dua kanal, jadi lift juga satu. (3) Saran harian dan form kampanye tetap satu kanal; di luar cakupan. (4) PR ini 5 bagian dan di bawah 2.500 baris tetapi menyentuh migrasi; UI dan migrasi satu tujuan, jadi tetap satu PR di bawah 1.500 baris kode.
