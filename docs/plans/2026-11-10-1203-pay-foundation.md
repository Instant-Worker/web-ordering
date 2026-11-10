# Kerangka Servana Pay (#1203)

## Problem

Servana Pay (PAY-00, ADR-112) belum punya tempat, skema, atau kontrak API. Tanpa itu PAY-02 (inti) dan adapter gateway tidak bisa dimulai. Yang melihat hasilnya: engineer (kita sendiri), lewat `services/pay` yang bisa dijalankan dan diuji.

## Research

- PAY-D1 meminta repositori sendiri; pertanyaan terbuka 3 menyebut alasan menunda: CI dan aturan merge perlu disalin. Sesi ini hanya punya akses ke repo `web-ordering` dan tidak boleh membuat repo, jadi kerangka dimulai sebagai direktori `services/pay` di repo ini. Ia paket npm sendiri (package.json, lockfile, tsconfig, vitest, migrasi sendiri), tidak diimpor oleh `src/` dan tidak masuk image Docker (`.dockerignore`), sehingga bisa dipisah dengan `git subtree split` tanpa menulis ulang. ADR-112 diubah menjadi "mulai di `services/pay`, pindah ke repo sendiri begitu CI dan aturan merge siap disalin".
- Root `tsconfig.json` memakai `**/*.ts`; `services` dikeluarkan supaya `tsc` dan `next build` tidak memeriksa paket lain, dan eslint mengabaikannya.
- `.github/workflows/ci.yml` job `Test` sudah punya PostgreSQL sekali pakai; satu langkah ditambahkan yang menjalankan `npm run check` di `services/pay` memakai `TEST_DATABASE_URL`.
- `PaymentProvider` di `src/lib/integrations/payment-provider.ts` dan adapter Singapay di #1202 tetap di tempatnya; PAY-02 mendefinisikan kontrak `ProviderAdapter` berbasis kemampuan, PAY-03/06 memindahkan adapter.
- npm gagal (`edgesOut`) memasang paket ini tanpa `legacy-peer-deps`; `.npmrc` paket menyetelnya.

## Principles that apply

`docs/principles/data-security.md` (migrasi baru, tidak mengedit yang berlaku, kunci hanya ciphertext), `testing.md`, CLAUDE.md: uang integer rupiah, setiap kueri berlingkup `merchant_id`, `Idempotency-Key` pada pembuatan, tidak ada UI atau kode order yang memanggil gateway.

## Desain (Figcraft)

Tidak ada UI.

## Perbandingan Hono dan Fastify (PAY-D11)

| | Hono | Fastify |
| --- | --- | --- |
| Bentuk | Fetch API (`Request`/`Response`), `app.request()` untuk uji tanpa membuka port | Objek request/reply sendiri, `inject()` untuk uji |
| Ukuran dan dependensi | Kecil, nol dependensi | Lebih besar, ekosistem plugin luas |
| SSE | Helper bawaan (`streamSSE`) | Plugin |
| WebSocket | `ws` pada server Node yang sama (PAY-04) | `@fastify/websocket` |
| Validasi | Zod di batas (PAY-02) | Skema JSON bawaan |

Dipilih **Hono**: kode handler berbasis standar Web (mudah dipindah dan diuji), dan Pay hanya butuh sedikit rute. Fastify tetap pilihan bila kelak butuh plugin yang tidak ada di Hono.

## Units

1. **Kerangka paket**: `services/pay` (package.json, tsconfig, vitest, `.npmrc`), Hono `/healthz`, bentuk galat stabil. Uji: `tests/app.test.ts`.
2. **Skema**: `db/migrations/0001_init.sql` semua tabel bagian 7 PRD, penjaga di database (jumlah positif, mata uang IDR, satu attempt sukses per payment, tabel hanya-tambah), pelari migrasi `src/migrate.ts`. Uji: `tests/migrations.test.ts` (dua kali jalan, penjaga).
3. **Kontrak**: `openapi.yaml` (token, payments, cancel, refunds, events). Uji: `tests/openapi.test.ts` (semua `$ref` terpecahkan, `operationId` unik, `Idempotency-Key` wajib pada tiap POST).
4. **CI dan repo**: langkah `Servana Pay` di job Test, pengecualian di tsconfig/eslint/.dockerignore.
5. **Dokumen**: ADR-112, kartu PAY-01 dan ROADMAP.

## Definition of Done

- [ ] `npm run check` di `services/pay` lulus, termasuk uji migrasi pada PostgreSQL.
- [ ] Root `tsc`, eslint, dan image Docker tidak berubah perilaku.
- [ ] Kartu PAY-01 dan ROADMAP diperbarui.

## Verification

`cd services/pay && npm ci && TEST_DATABASE_URL=postgres://... npm run check` (10 uji). Tanpa `TEST_DATABASE_URL` uji migrasi dilewati (sama dengan suite lain di repo).

## Rollout

Tidak ada deploy: belum ada aplikasi Coolify untuk Pay, dan tidak ada migrasi pada database produksi web-ordering (database Pay terpisah, belum dibuat). Rollback: revert PR. Migrasi Pay yang pertama kali dijalankan di database produksi Pay butuh kartu persetujuan owner.
