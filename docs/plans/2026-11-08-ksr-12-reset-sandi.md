# Reset kata sandi kasir oleh manajer atau owner (KSR-12, #1144)

## Problem

Kasir yang lupa kata sandi (ADR-010: masuk dengan email dan kata sandi) kini harus menunggu admin platform. Manajer atau owner perlu membuat tautan atur ulang untuk satu kasir dari Studio. Servana tidak mengirim email, jadi tautan diberikan langsung ke kasir.

## Research

- Mekanisme admin platform: `createPasswordResetLink`, `readPasswordReset`, `redeemPasswordReset` (`src/server/platform/people.ts`), tabel `password_reset_links` (0023), halaman `/admin/reset/[token]`. Hanya hash SHA-256 token yang disimpan, satu tautan terbuka per akun, memakai tautan mengeluarkan akun dari semua perangkat (Studio dan Counter).
- Jangkauan manajer sudah ada di `src/server/staff/staff.ts` (`reach`, `lockMember`): izin `staff.manage`, tidak mengubah diri sendiri, izin peran target dan toko target harus dalam jangkauan.
- Celah yang ditemukan: halaman tautan tidak membatasi percobaan; kata sandi satu akun berlaku di semua merchant.

## Principles that apply

`data-security.md` D1 (skop `merchant_id`), D6 (token tidak masuk log); `CLAUDE.md` (validasi di batas, tes keamanan); ADR-033, ADR-110.

## Desain (Figcraft)

Belum ada frame (kartu KSR-12: «Perlu frame»). Tidak ada UI di PR ini.

## Keputusan

- Tanpa migrasi: `created_by` memuat pengguna manajer, audit lewat `settings_audit_log` (tabel `password_reset_links`, tanpa token). Ini menghindari kartu persetujuan migrasi.
- Masa berlaku 2 jam (admin platform tetap 24 jam).
- Akun yang juga bekerja di merchant lain atau admin platform ditolak: kata sandi satu akun berlaku di semua merchant, jadi merchant tidak boleh mengubahnya. Jalurnya admin platform.
- Pembatasan: 10 tautan per jam per manajer (`staff_reset_link`, dihitung setelah tautan dibuat), 10 percobaan salah per 15 menit per alamat di halaman tautan (`password_reset_ip`).
- Menonaktifkan staf mencabut tautan yang masih terbuka.

## Units

1. **Server (PR ini):** `createStaffPasswordResetLink` di `staff.ts`, dua jenis batas di `limits.ts`, pembatasan di `resetPasswordAction`, teks tautan kedaluwarsa menyebut manajer. Bukti: `tests/staff.test.ts`, `tests/rate-limits.test.ts`.
2. **Studio (menunggu gerbang):** tombol «Buat tautan atur ulang» di daftar staf (`/admin/m/<slug>/staff`), tautan tampil sekali dengan tombol salin dan masa berlaku, konfirmasi sebelum mengganti tautan lama, pesan error yang menjelaskan langkah berikutnya (akun di merchant lain: hubungi admin Servana). Syarat sebelum ditulis, dari `docs/prd/README.md`: alur persona (manajer, kasir; simulasi), kasus tepi di Figcraft (tanpa izin, akun bersama, batas tercapai, tautan kedaluwarsa), kriteria selesai dengan aksesibilitas, halaman manual di `docs/manual/`, cara mengukur (tautan dibuat lalu dipakai dalam 2 jam; permintaan ke admin platform turun). Server action memakai pola `run`/`runLink` di `staff/actions.ts` dan menambah nama aksi telemetri.

## Definition of Done

- [x] Tautan satu kali pakai, kedaluwarsa, hanya hash tersimpan.
- [x] Izin `staff.manage`, jangkauan peran dan toko, bukan diri sendiri, `merchant_id` pada setiap query.
- [x] Pembatasan pembuatan dan percobaan; audit tanpa token.
- [x] Tes keamanan lulus di PostgreSQL.
- [ ] Layar Studio (menunggu gerbang).

## Verification

`npx tsc --noEmit`, `npx eslint`, `npx vitest run tests/staff.test.ts tests/rate-limits.test.ts tests/platform-admin.test.ts` dengan `TEST_DATABASE_URL`.

## Rollout

Tanpa migrasi, tanpa env baru, tanpa langkah manual. Tidak ada layar, jadi tidak terlihat sampai unit 2. Rollback: revert PR.

## Plan review

Satu putaran: batas pembuatan dihitung di luar transaksi (Kysely tidak mengizinkan transaksi bersarang), sehingga dua permintaan serentak bisa melewati batas satu kali; diterima karena batas ini hanya pencegah penyalahgunaan.
