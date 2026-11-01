# Definisi selesai peluncuran Nostro

Tidak ada issue GitHub untuk halaman ini; sumbernya tugas Mission Control 9 (PM ordering).
Halaman ini menjawab satu pertanyaan: apa yang harus QA lihat sendiri sebelum satu cabang Nostro
boleh melayani tamu sungguhan. Satu baris = satu hal yang bisa diperiksa. Tidak ada angka target.

## A. Bisa diperiksa QA sekarang

| # | Kriteria | Cara memeriksa |
| --- | --- | --- |
| A1 | Setiap PR ke `main` punya `CI Report` dan `PR hygiene` hijau di head yang di-merge, plus persetujuan `servana-reviewer`; tidak ada PR yang masuk lewat jalur lain | `gh pr list --state merged --limit 20 --json number,mergedAt,labels` — tidak ada `do-not-merge` atau `review:changes-requested` di head yang di-merge (`docs/principles/process.md` bagian Merge) |
| A2 | Merge ke `main` men-deploy sendiri dan job deploy membuktikan container yang jalan adalah image yang baru dibangun | `gh run list --workflow ci.yml --branch main --limit 1` (run `CI` terakhir, bukan run `Auto merge`) berisi job `Deploy production` conclusion `success` (ADR-032, `docs/DECISIONS.md:180`) |
| A3 | Production menjawab di keempat pintu yang diperiksa script deploy | `gh run view <run-id> --json jobs` → job `Deploy production` `success`; lognya mencatat `GET /` 2xx, `/counter` 2xx, `/admin` 2xx atau 3xx karena mengalihkan ke halaman masuk (`scripts/deploy-coolify.sh:156`), dan `POST /api/internal/crm/tick` 200 — tick hanya 200 bila dikirim dengan header `authorization: Bearer $CRM_CRON_SECRET`, tanpa header itu jawabannya 404 (`src/app/api/internal/crm/tick/route.ts:16`) |
| A4 | Toko dianggap belum tersambung ke ESB selama `integrations.config` masih fixture, jadi "terkirim ke POS" di mode uji bukan bukti | buka panel POS toko di Studio: label **Mode uji** = masih fixture (`docs/INTEGRATIONS.md:46`) |
| A5 | Akun Midtrans mode sandbox tidak mengambil uang di build produksi; jalur bayar online jatuh ke bayar di kasir dan Studio memberi tahu | banner Pembayaran menampilkan "mode uji coba" atau "belum tersambung", bukan "tersambung" (`docs/DECISIONS.md:206`) |
| A6 | Order hanya sampai ke ESB setelah lunas | buat order bayar-di-kasir, kirim sebelum bayar, lalu lihat status pesanan tetap `placed` dan tidak ada job ESB terkirim (`docs/DECISIONS.md:166`) |
| A7 | Status pembayaran hanya berubah dari server: notifikasi bertanda tangan cocok dengan status yang diambil server, nominal dan order id sama | kirim notifikasi Midtrans dengan `signature_key` salah: jawabannya 500, `webhook_events` baris itu `error = status_mismatch`, status pesanan tidak berubah (`docs/DECISIONS.md:211`, D4) |
| A8 | Uang tidak pernah berupa pecahan: total yang ditagih, total di halaman konfirmasi, dan total order di DB identik | bandingkan tiga nilai untuk satu order nyata (D3, `docs/principles/data-security.md:11`) |
| A9 | Struk WA hanya terkirim bila WhatsApp hidup dan `ORDER_BASE_URL` https; bila tidak, Counter bilang "Struk WA belum aktif" dan tidak mengirim apa pun | bayar satu order dengan `ORDER_BASE_URL` kosong: tidak ada pesan keluar (`docs/INTEGRATIONS.md:154`, ADR-071) |
| A10 | Keranjang menolak order mode yang berubah di tab lain (#487) | dua tab, ubah cara pesan di tab A, checkout di tab B: tab B menolak dengan pesan, bukan diam-diam memakai mode baru |
| A11 | Aksi Studio tanpa izin memberi alasan dan jalan "Minta akses", bukan form mati atau tombol hilang (#415) | masuk sebagai staf tanpa izin, buka halaman yang butuh izin itu |

## B. Belum bisa diperiksa QA sampai pihak luar bergerak

Sebutkan salah satu dari ini kalau ada yang bertanya kenapa peluncuran belum boleh jalan; jangan
diganti dengan klaim.

- **ESB asli.** Kontrak OMS — base URL per environment, skema auth, payload order dan menu, idempotensi, kode error, rate limit — belum ada (`docs/INTEGRATIONS.md:61`, issue #62 terbuka). Sampai itu ada, integration tetap `fixture` dan A4 selalu "Mode uji".
- **Satu order tamu sungguhan sampai ESB.** Kriteria: order tamu yang dibayar online berakhir `sent_to_pos` dengan id order dari ESB, bukan berawalan `FIXTURE-` (`docs/GLOSSARY.md:64`). Mustahil sebelum butir di atas.
- **Midtrans produksi.** Akun merchant Nostro di mode produksi, metode yang aktif, siapa menanggung biaya, kebijakan refund — masih pertanyaan terbuka (`docs/PRODUCT.md:47`). Sandbox tidak bisa menggantikan A5.
- **Refund dan cancel otomatis di sandbox Midtrans** belum diuji (issue #489 tertutup untuk kodenya; uji sandbox-nya milik owner).
- **Uji persona putaran 2** (#156) belum dijalankan.
- **A11 selalu gagal sekarang:** #415 masih terbuka dan tidak ada tombol "Minta akses" di kode, jadi masuk sebagai staf tanpa izin tetap berakhir jalan buntu sampai #415 ditutup.
- **Kunci yang pernah tertempel di chat** belum dirotasi: AI Kenari, `SENTRY_AUTH_TOKEN`, kunci admin OpenWA dan password DB-nya. Hanya owner yang bisa menyatakan ini selesai (`docs/ROADMAP.md:467`).
- **Login Studio owner** belum ada; dibuat dengan `npm run admin:create-user` di server milik owner (`docs/ROADMAP.md:468`).
- **Reset data Nostro di prod** butuh persetujuan owner lebih dulu (`docs/ROADMAP.md:470`).

## C. Di luar lingkup peluncuran pertama

Menggantikan ESB POS, KDS, inventori atau akuntansi; aplikasi native, akun tamu, loyalti, dan dispatch
ojol; menyimpan data kartu atau menjadi pemroses pembayaran; mengarang fakta menu (`docs/PRODUCT.md:40`).

## D. Kapan dinyatakan selesai

Peluncuran dinyatakan selesai hanya bila: A1–A11 lulus di production (bukan di dev), dan setiap butir di
bagian B ditutup dengan bukti dari pemiliknya — order ESB asli, akun Midtrans produksi, uji sandbox
refund, laporan persona, pernyataan rotasi kunci, login owner, dan persetujuan reset data. Laporan
penutup ditulis PM ordering dengan menunjuk bukti per butir, bukan ringkasan.
