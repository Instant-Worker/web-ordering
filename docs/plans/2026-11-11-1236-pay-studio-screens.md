# Layar Studio Servana Pay (#1236)

## Problem

PAY-07: setup merchant di Pay (toko, gateway, metode) hanya bisa lewat SQL. Staf Studio butuh layar untuk mendaftarkan toko, menyambungkan Singapay sandbox, memilih metode, dan menguji sebelum tamu membayar.

## Research

- Pay tidak punya API untuk `stores`, `provider_configs`, atau `enabled_methods`; `createPayment` hanya menerima gateway berstatus `sandbox_ok` atau `active` (`services/pay/src/payments.ts`), jadi gateway baru tidak bisa dipakai tanpa jalur uji.
- Kunci Singapay dibaca dari lingkungan Pay (`src/adapters/singapay`), jadi layar tidak menerima kunci: tidak ada rahasia lewat Studio, chat, atau GitHub.
- Setelah PAY-08a (#1237) web-ordering punya klien Pay (`src/server/payments/pay/client.ts`, env `PAY_API_URL`, `PAY_CLIENT_ID`, `PAY_CLIENT_SECRET`); Studio memakai klien yang sama, bukan klien kedua.

## Keputusan yang dibuat di sini

- Pay: `GET /v1/merchants/{id}/setup`, `PUT .../stores/{store_id}`, `PUT .../gateways/{provider}`, `PUT .../gateways/{provider}/methods/{method}`, `POST|GET .../gateways/{provider}/tests`. Hak per merchant lewat `client_grants`, sama seperti rute lain; merchant dan klien Studio tetap dibuat operator (SQL).
- Uji sandbox = tagihan Rp10.000 langsung ke adapter, di luar tabel `payments`; dicatat di `audit_log` (`gateway.test_started`). Saat lunas dengan jumlah tepat, gateway `draft` menjadi `sandbox_ok` (`gateway.test_passed`). Jumlah lain tidak lulus.
- Hanya sandbox: `environment` selalu `sandbox` sampai gateway disetujui (ADR-112).
- Id toko dan merchant di Pay sama dengan id di web-ordering.
- Tanpa migrasi: semua tabel sudah ada (0001, 0005).
- Izin: `integration.manage` untuk mendaftarkan toko, menyambungkan, dan menguji; `payment.config` untuk membuka halaman dan sakelar metode.

## Desain (Figcraft)

https://figcraft.instantserver.dev/ (halaman "Desain PR 11 Nov", frame "STUDIO SERVANA PAY (1)-(5)"; PNG di servana-design/pr-ui-11nov/). Status hanya Draft dan Uji berhasil; status gateway milik merchant di Pay, jadi semua toko terdaftar menampilkan status yang sama. Sakelar metode berlaku untuk semua toko.

## Units

1. **Pay admin API** (`services/pay/src/admin.ts`, `app.ts`, `openapi.yaml`): `tests/admin.test.ts` (8 uji: toko, isolasi merchant, sambung, metode, gerbang draft, uji sandbox).
2. **Klien Pay**: metode setup ditambahkan ke `PayPaymentProvider` (`pay/client.ts`): `tests/pay-setup-client.test.ts`.
3. **Layar Studio** (`payments/pay` daftar toko, `payments/pay/[store]` detail, `PayTabs`, `PayMethodSwitch`, `PayGatewayTest`): `tests/pay-setup-dom.test.ts`.

## Definition of Done

- [x] Toko bisa didaftarkan dari Studio, dua kali tanpa efek ganda.
- [x] Gateway tersambung berstatus `draft`, tidak menerima payment sampai uji lulus.
- [x] Metode hanya yang didukung gateway; batas nominal divalidasi.
- [x] Staf tanpa izin tidak bisa mengubah; merchant lain tidak terbaca.

## Verification

`services/pay`: `npm run check` (94 uji dengan PostgreSQL). Root: `npx vitest run tests/pay-setup-client.test.ts tests/pay-setup-dom.test.ts`, `tsc --noEmit`, eslint pada berkas yang disentuh.

## Rollout

Tanpa env baru: memakai `PAY_API_URL`, `PAY_CLIENT_ID`, `PAY_CLIENT_SECRET` dari PAY-08a (klien itu perlu grant per merchant di Pay). Tanpa env, halaman hanya menampilkan catatan. Rollback: hapus env atau revert PR; tidak ada data baru selain baris Pay.

## Plan review

Celah yang diterima: sakelar per toko ada di API tapi belum di UI; riwayat/refund/banner kesehatan/live menyusul. Owner mewajibkan desain dari desainer; UI mengikuti frame Figcraft di atas.
