# Ulasan Google Maps, langkah 1: ajakan lewat antrean pesan CRM (#406, Refs #746)

Dasar: issue #406 dan #746, spek PM CRM `servana-crm/06-spesifikasi-fase2-crm.md` (Bagian 1, "Langkah 1" dan kriteria penerimaan 1 sampai 10), jawaban PM CRM `servana-crm/fase2-jawaban-qa.md` (Q-ULS-01 sampai -14), cek kode `servana-crm/fase2-cek-kode.md`. Keputusan: ADR-094. Migrasi: `0128`.

**Nomor yang dipakai (dicek 3 Nov 2026, `origin/main` 4bfa76ad dan semua PR serta cabang terbuka).** Migrasi tertinggi di main `0111`; terbuka: `0112` (#758), `0114`/`0115` (#761), `0116` (#765), `0117`/`0118` (#769). Rencana CRM-WA mencadangkan `0119` sampai `0121`, rencana order WA (sudah di main lewat #763) mencadangkan `0122` sampai `0127`. Maka PR ini memakai **`0128`**. ADR tertinggi: `ADR-093` (#768). PR ini memakai **ADR-094**. Tidak ada cabang atau PR yang membawa `0128` atau `ADR-094`. Cek ulang sebelum merge.

## Problem

Ulasan Google yang baik bertambah hanya kalau tamu diminta, dan permintaan itu sekarang dikerjakan owner dengan tangan. Setelah tamu menilai pesanan, Servana mengirim satu ajakan WhatsApp berisi link ulasan cabang, lewat antrean pesan CRM yang sudah ada, tanpa Google API. Yang terlihat owner: satu kartu "Ulasan Google" di Penilaian tamu, kolom "Ajakan ulasan" per penilaian, dan satu angka "Ajakan ulasan terkirim bulan ini".

Langkah 2 (ulasan Google tampil dan dibalas di Studio, draf balasan AI) tidak dibangun. Itu bergantung pada riset #746 yang disetujui PM CRM dulu.

## Keputusan yang diambil di rencana ini

1. **Ajak siapa: bawaan "Nilai 4-5 saja", bisa diganti per merchant ke "Semua yang menilai".** Owner belum memutuskan. Keputusan 19 Okt memilih 4-5; PM CRM merekomendasikan semua karena kebijakan kontribusi Google (dibaca engineering 3 Nov 2026, support.google.com/contributionpolicy/answer/7400114) melarang "selectively solicit positive reviews" dan imbalan untuk ulasan. Jadi 4-5 adalah keputusan owner, bukan pilihan yang disukai kebijakan Google; owner perlu memutuskan sebelum saklar dinyalakan. Bawaan 4-5 mengikuti keputusan yang sudah tertulis; risikonya ada di atas. Kartu menampilkan peringatan jujur di bawah pilihan itu. Pengaturannya `crm_review_settings.audience` (`satisfied` atau `all`); mengubah bawaan nanti cukup satu konstanta dan satu ADR. Tidak ada perubahan bawaan untuk merchant yang sudah ada (D9): saklar mati bawaan.
2. **Satu pintu keluar.** Ajakan hanya menulis baris `crm_messages` (promo WhatsApp, tanpa kampanye) dan membiarkan pengirim yang ada memproses: izin promo, batas 1 promo per 7 hari lintas kanal, jam 09.00-20.00, giliran dan kuota nomor, jeda otomatis, baris BERHENTI, dan pembatalan saat BERHENTI. `chooseSender` ada di PR #769 yang belum merge, jadi tidak disentuh; saat PR itu masuk, ajakan ikut karena ia hanya baris antrean. Tes menjaga bahwa berkas baru tidak mengirim sendiri.
3. **Keputusan waktu diambil saat kirim, bukan saat dinilai.** Penilaian hanya mencatat baris `pending` (jatuh tempo +1 jam, hangus +24 jam). Jam CRM menilai aturan 1 jam kemudian, jadi izin yang dicabut, batas 7 hari yang berakhir di dalam jendela (Q-ULS-09) dan link yang dihapus dihitung dengan keadaan terbaru.
4. **Ditunda dengan alasan:** "Kirim tes ke nomor uji" (kriteria 9) dan label "Sementara dikirim lewat nomor Servana". Tes ke nomor uji butuh jalur kirim langsung baru, dan itu pintu WhatsApp baru yang dilarang sampai `chooseSender` merge; sampai saat itu tidak ada kode yang bisa mengirim ajakan ke nomor selain tamu sendiri, dan pelanggan uji tidak pernah diajak (Q-ULS-11). Label nomor Servana bergantung pada `chooseSender` (#769). Teks ajakan bisa diedit ("Ubah teks") juga ditunda: teks bawaan tetap, tanpa hadiah, dijaga tes.

## Desain (Figcraft)

Desain kartu "Ulasan Google" dan kolom "Ajakan ulasan" ada di halaman Figcraft Fase 2, papan `f2-ulasan-desk` dan `f2-ulasan-hp` (kartu kosong, terisi, link ditolak, kolom Ajakan ulasan, nomor toko terputus). Tautan per halaman ada di `/mnt/project-files/servana-design/figcraft-tautan.md` (bagian "Fase 2"); tautan dan token tidak disalin ke repo. Papan `crm-c6-ulasan` adalah rancangan Langkah 2 dan tidak dibangun (Q-ULS-13). Yang berbeda dari papan: bawaan "Ajak siapa" adalah "Nilai 4-5 saja" (papan menyarankan "Semua"), dan tanpa tombol "Kirim tes" serta "Ubah teks" (butir 4 di atas). Prototipe bukan sumber perilaku; kode yang menentukan.

## Ruang lingkup

**Masuk.**
- Migrasi `0128`: `crm_review_settings` (saklar, audiens), `crm_review_links` (link per cabang), `crm_review_invites` (satu baris per pesanan, kunci unik `(merchant_id, order_id)`).
- `src/server/crm/review-invite.ts`: `parseGoogleReviewUrl` (https dan alamat Google saja), `saveReviewSettings`, `planReviewInvite` (dipanggil `submitGuestFeedback` setelah penilaian tersimpan, dibungkus try/catch), `runDueReviewInvites` dan `expireStaleReviewInvites` (di `runCrmMaintenance` sebelum dispatch), `inviteView`, `invitesForOrders`, `invitesSentSince`.
- Studio, Penilaian tamu: kartu "Ulasan Google" (hanya Owner), kolom "Ajakan ulasan", angka bulanan. Aksi `saveReviewInviteSettingsAction`, event `crm.review_invite_settings_saved`.

**Tidak masuk.** Google API apa pun; Langkah 2; email (spek: bagian email dari ajakan ulasan tidak ada); "Kirim tes" dan "Ubah teks" (butir 4); label nomor Servana (#769); saringan "Ajakan belum terkirim" (papan menggambarnya, kolom sudah memberi informasi yang sama).

## Aturan dan di mana ditegakkan

| Aturan (kriteria spek 06) | Tempat | Tes |
| --- | --- | --- |
| 1. Tanpa link, saklar tidak bisa menyala; link kosong saat menyala ditolak (Q-ULS-03) | `saveReviewSettings` | `crm-review-invite.test.ts` "the Ulasan Google card" |
| 2. Link bukan Google ditolak dengan kalimat spek; hanya https (Q-ULS-01) | `parseGoogleReviewUrl` | "the review link" |
| 3. Nilai 4-5 + izin promo + nomor terbukti: tepat satu ajakan, 1 jam sampai 24 jam, jam 09.00-20.00 | `planReviewInvite`, `decide`, pengirim yang ada | "when a guest rates", "the CRM clock" |
| 4. Tanpa izin promo: tidak ada ajakan, alasan tertulis; nomor belum dikonfirmasi (Q-ULS-07) | `decide`, `enqueueMessage` | idem |
| 5. Nilai 1-3: tidak ada ajakan (bawaan) | `planReviewInvite` | idem |
| 6. Sudah dapat promo 7 hari: tidak dikirim; boleh bila batas habis di dalam jendela (Q-ULS-09) | `decide` (`hadRecentPromo`) | dua tes batas 7 hari |
| 7. Satu ajakan per pesanan, kirim ulang tetap satu | kunci unik + kunci pesan `review:<pesanan>` | "keeps one invite per order" |
| 8. BERHENTI membatalkan yang antre | pengirim yang ada (`sendBlockedReason`) | "withdrawn consent" |
| 9. Tes hanya ke nomor uji | tidak ada jalur kirim; pelanggan uji tidak diajak | "never invites a test customer", penjaga kode |
| 10. Tanpa imbalan di teks mana pun (Q-ULS-04) | `REVIEW_INVITE_BODY` | "promises nothing in return" |
| 90 hari per tamu per cabang (Q-ULS-10) | `decide` | "at most once per branch in 90 days" |
| Hangus lewat 24 jam, tidak dikirim belakangan | `expireStaleReviewInvites` | "Hangus" |
| Isolasi merchant (D1) | semua query berkunci `merchant_id` | "keeps merchants apart" |
| Tidak ada pintu WhatsApp baru | penjaga kode di tes | "has no way to send on its own" |

## Units

1. **Rencana, ADR-094, migrasi `0128`, tipe DB.** Berkas ini, `docs/DECISIONS.md`, `db/migrations/0128_crm_review_invites.sql`, `src/server/db/types.ts`.
2. **Inti server.** `review-invite.ts`, pemanggilan di `feedback.ts` dan `maintenance.ts`, tes DB dan tes aturan.
3. **Studio.** Kartu, kolom, angka bulanan, aksi, event telemetri.

Satu PR (rencana + inti + Studio, di bawah 1.000 baris kode tanpa rencana, tipe, dan tes). Riset #746 adalah PR terpisah berikutnya (`Refs #746`).

## Definition of Done

- [x] Kriteria 1 sampai 8 dan 10 dibuktikan tes; kriteria 9 dipenuhi dengan tidak adanya jalur kirim (butir 4).
- [x] Bawaan "Nilai 4-5 saja" dan batas `SATISFIED_FROM` sama dengan `HIGH_RATING` dijaga tes.
- [x] Tidak ada migrasi lama diubah; `npm run db:types` dijalankan.
- [ ] QA smoke di build lokal PR ini sebelum label `do-not-merge` dilepas.

## Verification

`npx tsc --noEmit`, `npx eslint` pada berkas yang berubah, `TEST_DATABASE_URL=... npx vitest run tests/crm-review-invite.test.ts tests/guest-feedback.test.ts tests/telemetry.test.ts tests/form-fields.test.ts tests/db-migrations.test.ts tests/crm-cron.test.ts`. Semua tes memakai `FakeMessageSender`; tidak ada WhatsApp atau email nyata sebelum 5 Nov 2026.

## Rollout

Migrasi `0128` additive (tiga tabel baru); versi lama mengabaikannya. Saklar mati bawaan, jadi merchant yang ada tidak berubah sampai Owner menyalakannya. Pengirim nyata tetap menunggu keputusan owner 5 Nov. Rollback: revert PR; tabel dibiarkan (forward-only).

## Pertanyaan terbuka

1. **Owner:** ajak semua tamu atau hanya 4-5? Bawaan di sini 4-5; PM CRM merekomendasikan semua. Perlu jawaban sebelum Nostro menyalakan saklar.
2. **PM CRM:** boleh "Kirim tes ke nomor uji" dan "Ubah teks" menyusul setelah `chooseSender` (#769) merge?
3. **Diputuskan koordinator (3 Nov):** dua link dibiarkan terpisah dulu (`crm_review_links` per cabang dan `merchant_feedback_settings.public_review_url`, ADR-041). **Tindak lanjut:** satukan keduanya (mis. tombol di halaman status memakai link cabang) di PR lain; owner kini mengisi dua tempat.
4. Riset Langkah 2 (#746): `docs/plans/2026-11-03-riset-ulasan-google-langkah2.md`, PR terpisah.

## Plan review

Satu putaran terhadap koherensi, kelayakan, dan aturan `CLAUDE.md`. Temuan: (a) kolom `store_id` di `crm_review_links` memakai kunci asing komposit ke `stores`, jadi link lintas merchant mustahil di tingkat database; (b) aturan 7 hari yang dinilai saat antre akan membuang ajakan yang boleh dikirim di dalam jendela (Q-ULS-09), jadi penilaian dipindah ke jam CRM; (c) templat ajakan tidak boleh muncul di daftar isi pesan atau editor gaya, jadi memakai `style_key` di luar katalog.
