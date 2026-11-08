# Balasan Kak Servi tampil bertahap di chat web, ROB-03c (#1102)

## Problem

Balasan Kak Servi di chat web muncul sekaligus dan layar langsung melompat ke bawah. Owner (8 Nov 2026) meminta balasan tampil bertahap seperti asisten AI, tidak terlalu cepat, dengan scroll halus. Yang menyadari: tamu yang membaca di layar 390 px.

## Research

- `src/app/order/[tenantSlug]/kak-servi/route.ts` mengembalikan satu JSON utuh, dan teks balasan dirangkai klien dari jawaban server (`answerText` di `KakServiChat.tsx`); teks tawaran ditulis server dari templat. Tidak ada aliran token model, jadi tidak ada yang diteruskan: yang bertahap hanyalah penampilan.
- Scroll lama: `scrollTo({ top: scrollHeight })` instan di `KakServiChat.tsx`, tiap `messages` berubah.
- Token gerak ada di `src/lib/motion.ts` (cermin `motion.css`, dijaga `tests/motion-tokens.test.ts`); `prefersReducedMotion()` sudah dipakai di chat ini.
- Tes yang ada: `tests/kak-servi-chat-dom.test.ts` (reduced motion dinyalakan di hampir semua tes, jadi tampil langsung tetap benar).

## Principles that apply

`AGENTS.md` gerak dan state (token, reduced motion lompat ke akhir, makna tidak hanya di gerak), `CLAUDE.md` (server menyusun dan memvalidasi balasan penuh sebelum apa pun tampil; tanpa migrasi), `docs/CONTENT_STANDARDS.md` untuk teks tombol.

## Desain (Figcraft)

Papan Figcraft «ROB gerak chat» (`servana-design/fase-berikutnya/README.md`): titik mengetik 400 sampai 900 ms, teks bertahap sekitar 30 karakter per detik per kata, ketuk balon lompat ke akhir, ikut-scroll berhenti bila tamu menggulir lebih dari 24 px ke atas, tombol «Ke pesan terbaru» 44 px, reduced motion fade 120 ms tanpa gulir halus dan titik diam. Angkanya usulan untuk diuji; semuanya di `replyReveal`.

## Units

1. **Token**: `replyReveal = { charsPerSecond: 30, typingMinMs: 400, typingMaxMs: 900, typingPerCharMs: 5 }` di `src/lib/motion.ts`; tiap kata menunggu panjangnya / 30 detik.
2. **Teks bertahap**: `RevealText` di `KakServiChat.tsx`. Seluruh teks sudah ditata sejak awal (bagian yang belum tampil `visibility: hidden`), jadi bagian yang sudah tampil tidak bergeser. Teks bertahap `aria-hidden`; pembaca layar mendapat teks penuh sekali lewat `sr-only` setelah selesai. Berlaku untuk balasan model dan kalimat tawaran; sapaan, ringkasan tambah, dan balasan tanpa model tetap langsung. Reduced motion: tanpa `reveal`; paragraf memudar 120 ms (`motionV2.reducedFade`, lewat Web Animations karena aturan global memotong animasi CSS jadi 1 ms), titik tidak ditampilkan.
3. **Kartu setelah teks**: kartu hidangan, tawaran, dan tombol «Ubah» menunggu teks selesai. Ketuk teks menampilkan semuanya; mengirim pesan berikutnya menyelesaikan balasan yang sedang berjalan.
4. **Scroll**: `behavior: "smooth"` (`"auto"` bila reduced motion); mengikuti selama tamu di dekat ujung (24 px). Hanya gerak naik yang menghentikan ikut-scroll (scroll halus sendiri hanya turun). Setelah itu muncul tombol «Ke pesan terbaru» (`.kak-servi__down`, sticky di log) yang mengembalikan ikut-scroll dan memindahkan fokus ke log. Tamu yang mengirim pesan kembali diikuti.
5. **Tes**: blok baru di `tests/kak-servi-chat-dom.test.ts`: bertahap dengan fake timers, tidak berubah, kartu dan teks pembaca layar setelah selesai, reduced motion langsung penuh dengan scroll `auto`, ketuk untuk lewati, tidak menarik paksa setelah digulir ke atas.

## Definition of Done

- [ ] Titik mengetik lalu teks sekitar 30 karakter per detik, bagian yang tampil tidak berubah.
- [ ] Kartu muncul setelah teks selesai; reduced motion tampil penuh langsung dan scroll tanpa smooth.
- [ ] Tamu yang menggulir ke atas tidak ditarik; ada tombol «Ke pesan terbaru».
- [ ] Server, guardrail, tawaran, WhatsApp tidak berubah; tanpa migrasi.

## Verification

`npx tsc --noEmit`, `npx eslint`, `npx vitest run kak-servi robot motion-tokens`. QA: cek di 390 px dengan dan tanpa reduced motion (tangkapan layar belum ada).

## Rollout

Tanpa migrasi atau env. Rollback: revert PR.
