# Peran platform tetap untuk Servana Admin (ADM-07)

Rencana kartu ADM-07 di `docs/prd/servana-admin.md`, ADR-114. Papan desain ADM di Figcraft (halaman «Servana Admin», file Refactor) sudah ada. Migrasi disetujui owner 11 Nov 2026.

## Problem

Siapa pun admin platform lolos semua izin, termasuk uang (`hasPermission` di `src/server/auth/policy.ts`, `requirePlatformAdmin` di `session.ts`). Staf keuangan dan dukungan Servana tidak bisa diberi akses yang lebih sempit.

## Research

- `users.is_platform_admin` (migrasi 0001) menentukan admin. Dibaca di `auth/service.ts`, `auth/session.ts`, `counter/auth.ts`, `staff/staff.ts`.
- Halaman konsol `src/app/admin/(app)/platform/**` hanya memanggil `requirePlatformAdmin`; aksi lewat `platformChange` di `actions.ts` yang sama.
- Undangan admin: `platform_admin_invites`, `invitePlatformAdmin`, `acceptPlatformAdminInvite` di `src/server/platform/people.ts`.
- Tes yang ada: `tests/platform-admin.test.ts`, `tests/platform-signed-out.test.ts`.

## Principles that apply

`data-security.md` (guard di server, migrasi baru bukan sunting), `testing.md` (uji guard yang menggagalkan build), CLAUDE.md (merchant-owned query tetap dibatasi merchant).

## Desain (Figcraft)

Halaman «Servana Admin» di Figcraft (frame ADM-07 Orang dan peran; tautan dikirim ke owner oleh thread desain).

## Units

1. **Migrasi 0175**: kolom `users.platform_role` (owner, admin, finance, support) dan `platform_admin_invites.platform_role`. Semua admin yang ada menjadi `admin`; owner diisi sekali lewat `npm run admin:create-user -- --platform-role owner`.
2. **Peta izin** `src/server/auth/platform-roles.ts` dan `src/server/platform/action-permissions.ts` (Record lengkap: aksi baru tanpa izin gagal typecheck). Akun tanpa peran dibaca `admin`.
3. **Guard**: `requirePlatformPermission` di tiap halaman, cek peran di `platformChange`, navigasi menyesuaikan peran, dukungan tidak melihat nilai penjualan, keuangan tidak membuka merchant, `hasPermission` tidak memberi `finance.*` lewat jalan pintas admin (ADR-113). Di dalam merchant (Studio dan Counter) dukungan tidak mendapat izin uang (`report.read`, `report.close_day`, `payment.*`, `recon.*`, `expense.manage`, `charge.config`, `integration.manage`), dan finance tidak bisa masuk Counter atau membuka merchant.
4. **Orang dan peran**: undangan membawa peran, ubah peran (owner saja, bukan peran sendiri, owner terakhir tidak bisa diturunkan atau dicabut), dicatat di aktivitas.

## Definition of Done

- [ ] Peran admin tanpa akses keuangan dan tanpa ubah peran; keuangan tanpa kelola merchant; dukungan tanpa uang.
- [ ] Owner terakhir tidak bisa diturunkan atau dicabut.
- [ ] Uji guard: setiap halaman konsol memakai `requirePlatformPermission`, aksi memeriksa peran.

## Verification

`npx vitest run tests/platform-roles.test.ts tests/platform-admin.test.ts tests/platform-signed-out.test.ts` dengan `TEST_DATABASE_URL`; `npm run lint`; `npm run typecheck`.

## Rollout

Migrasi 0175 berjalan saat start (ADR-031), tidak menghapus data. Langkah manual setelah merge (owner): `npm run admin:create-user -- --email <email owner> --name "<nama>" --platform-role owner` di dev, lalu di production. Sampai itu dijalankan semua admin berperan `admin` dan belum ada yang bisa mengubah peran. Rollback: revert PR; kolom boleh tetap ada.

## Plan review

Satu putaran: akun lama tanpa peran dibaca `admin` agar tidak fail-open ke owner. Daftar permission dipakai ADM-06/02 berikutnya.
