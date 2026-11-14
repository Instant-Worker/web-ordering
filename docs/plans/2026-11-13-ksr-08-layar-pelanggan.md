# KSR-08: layar pelanggan T2

## Problem

Tamu di kasir T-series tidak melihat apa yang dicatat. Owner (8 Nov 2026) memasukkan layar kedua ke lingkup. Tanpa perangkat T2 asli, bagian yang bisa dibuat dan diuji sekarang adalah sisi web.

## Research

- `docs/prd/servana-kasir.md` bagian 5: isi usulan keranjang, total, QRIS, terima kasih, brand; tanpa data pribadi; saklar lokal per perangkat; WebView kedua atau SDK Sunmi [A].
- Cangkang Android hanya WebView di `/counter` dan jembatan `window.ServanaCounterNative` (`src/lib/printing/bridge.ts`, ADR-022).
- Keranjang dan total dihitung di `PosScreen` lewat `cartTotals` (`src/lib/counter/cart.ts`); pelanggan dan catatan ada di state yang sama, jadi harus disaring.

## Keputusan

- Halaman `/counter/display` tanpa sesi dan tanpa API; hanya menggambar `DisplayState` yang diterima dan memeriksanya lagi (`parseDisplayState`).
- `DisplayState` dibangun di sisi kasir dari menu dan keranjang; memuat nama menu, jumlah, nama pilihan, harga integer rupiah, baris total, dan brand. Tidak memuat nama, nomor, catatan, alasan diskon.
- Saluran: BroadcastChannel (halaman kedua di peramban dan, ASUMSI, WebView kedua). Cadangan untuk cangkang: kait opsional `showCustomerDisplay`, `hideCustomerDisplay`, `updateCustomerDisplay(json)` di jembatan dan `window.ServanaCustomerDisplay.update(json)` di halaman.
- Saklar lokal di `localStorage`, tidak ke server (ADR-110).
- QRIS tidak ditampilkan: penyedia bayar belum disetujui (PRD angka 25).
- Tanpa migrasi, tanpa perubahan API.

## Tes

`tests/customer-display.test.ts`: keranjang kosong, harga, catatan dan alasan diskon tidak bocor, validasi masukan, brand disaring, saklar, saluran (tampilan yang dibuka belakangan tetap dapat keadaan terakhir), dorongan JSON dari cangkang, halaman dari menunggu sampai terima kasih. Ditambah pemeriksaan visual 1280x800.

## Belum, perlu perangkat

Cangkang Android: `showCustomerDisplay` lewat Presentation API pada `DisplayManager`, uji di Sunmi T2 asli (apakah BroadcastChannel jalan antar WebView), frame layar belakang di Figcraft.

## Rollout

Tanpa migrasi; mati secara bawaan (saklar). Rollback: revert PR.
