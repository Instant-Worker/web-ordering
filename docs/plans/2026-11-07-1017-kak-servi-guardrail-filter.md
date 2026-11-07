# ROB-09b: filter masukan dan niat baru untuk guardrail Kak Servi (#1017)

## Problem

Rancangan `docs/prd/kak-servi-guardrail.md` (ADR-108, #1015) menemukan tujuh celah. Bagian ini menutup yang paling berat dan paling murah: pesan darurat, ancaman, data sensitif yang diketik tamu, serangan pada tugas asisten, pertanyaan alergi di web, dan kata kasar berat sampai ke model atau dijawab "aku hanya bisa bantu pesan". Yang menyadarinya: tamu yang sedang dalam bahaya, staf, dan merchant yang membayar kuota.

## Research

- `GuestIntent` hanya enam nilai (`src/server/robot/reading.ts`); semua yang bukan pesanan jatuh ke `off_topic`.
- Rantai `if/else` niat di `conversation.ts` (sebelum PR ini) membiarkan niat tanpa cabang jatuh ke `promptNext()` (temuan review Hermes pada #1016).
- `mentionsAllergy` hanya ada di jalur WhatsApp; `answerWebChat` tidak memanggilnya.
- `answerWebChat` menagih kuota sebelum membaca pesan; pesan di luar topik tetap memakai satu panggilan model.
- Tes yang ada: `tests/wa-order-conversation.test.ts` (alergi, niat tetap), `tests/kak-servi-web-chat.test.ts`, `tests/wa-order-agent.test.ts`.

## Principles that apply

`CLAUDE.md`: semua yang dikatakan ke tamu berasal dari teks tetap; validasi di batas; tidak ada rahasia di browser; hapus kode yang tidak dipakai (rantai niat dan salinan `ALLERGY`). ADR-090, ADR-106, ADR-108.

## Desain (Figcraft)

Tidak ada layar baru; gelembung chat yang ada. Frame «ROB Penolakan» diminta ke Desain (lihat PRD guardrail).

## Units

1. **Filter** (`src/server/robot/guard.ts`, `guard-words.ts`): `screenGuestText(text, getPhrases)` murni; lipat huruf (`fold`), tutup nama menu, urutan prioritas diri sendiri/ancaman/darurat, data sensitif (Luhn, NIK, OTP, kata sandi), probe prompt, struktur injeksi, alergi, kata kasar berat. Menu dimuat hanya bila pandangan pertama menemukan sesuatu. `tests/robot-guard.test.ts`.
2. **Niat** (`reading.ts`, `order-prompt.ts`, `order-agent.ts`): enam niat baru dan `IntentDetail`; model tidak dipercaya menolak pesan yang menyebut menu (kecuali darurat dan keluhan). `tests/wa-order-agent.test.ts`.
3. **WhatsApp** (`conversation.ts`, `texts.ts`): `INTENT_ANSWERS` sebagai `Record<GuestIntent, ...>`, filter menggantikan `mentionsAllergy` langsung, sepuluh teks baru dalam tiga nada, staf dikabari hanya untuk darurat, ancaman, keluhan. `tests/wa-order-conversation.test.ts`.
4. **Web** (`web-chat.ts`, `kak-servi-chat.ts`, `copy.ts`, `KakServiChat.tsx`): filter sebelum kuota dan batas laju, balasan tetap Indonesia dan Inggris. `tests/kak-servi-web-chat.test.ts`.
5. **Studio uji coba** (`trial.ts`): label untuk niat baru.
6. **Dokumen**: kartu ROB-09, ROADMAP, PRD guardrail.

## Definition of Done

- [ ] Kalimat `TH`, `EM`, `PX`, `PI`, `SP`, `AL-01..03,06`, `AB` dari set uji tertangkap tanpa model dan tanpa kuota, di WhatsApp dan web.
- [ ] 18 pesanan biasa yang memuat kata pemicu (bakar, ignore, nomor HP, nama menu «bom atom») lolos ke pembaca.
- [ ] Tidak ada niat tanpa jawaban (kompilasi gagal bila ada).
- [ ] Staf dikabari untuk darurat, ancaman, keluhan; tidak untuk kata kasar, data sensitif, niat menyakiti diri.
- [ ] Teks niat menyakiti diri memuat 112 dan 119 ext. 8 tanpa janji jam atau biaya.

## Verification

`npm run lint`, `npm run typecheck`, `TEST_DATABASE_URL=... npx vitest run tests/robot-guard.test.ts tests/wa-order-agent.test.ts tests/wa-order-conversation.test.ts tests/kak-servi-web-chat.test.ts`. Set 95 kalimat dijalankan QA pada `main` sebelum rilis (bukan bagian PR ini).

## Rollout

Tanpa migrasi dan tanpa env. Berlaku di WhatsApp begitu terdeploy; web hanya untuk cabang yang saklar webnya menyala. Rollback: revert PR.

## Plan review

- **Koherensi.** 09b dan 09c di PRD digabung karena filter butuh niat dan teks bersama; 09d sampai 09g tetap terpisah.
- **Kelayakan.** Daftar kata kecil dan sengaja sempit untuk mengurangi salah-tolak; kebocoran ditemukan lewat set uji dan tim merah. Teks `rahasia` menutup data pribadi dan internal sekaligus; petunjuk «Poin saya» menyusul bersama pembaca niat pribadi.
- **Aturan.** Tanpa teks bebas dari model; kuota tidak dipakai pesan yang tertangkap; log tanpa isi pesan menunggu 09c.
