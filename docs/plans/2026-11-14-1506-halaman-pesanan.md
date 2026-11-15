# Keranjang dan checkout jadi satu halaman Pesanan (#1506)

## Problem

Keranjang (`/cart`) dan checkout (`/checkout`) menampilkan barang dan total yang sama dua kali. Owner memutuskan 14 Nov 2026 untuk menggabungkannya jadi satu halaman Pesanan di `/checkout`, dan `/cart` mengalihkan ke sana. Penggabungan ini juga mengerjakan P1 dari `audit-klik-order.md`: cara bayar online jadi pilihan awal.

## Research

- `CartExperience` memegang baris pesanan, catatan, ubah pilihan, tambah menu, pasangan menu, dan `useCartQuote` yang meminta quote ke server. `CheckoutExperience` sudah meminta quote sendiri (`linePrices`), jadi quote di keranjang adalah permintaan ganda.
- Baris pesanan dipindah utuh ke `OrderItems`; komponen itu tidak meminta apa pun ke server dan menerima harga dari `linePrices` checkout.
- Tombol keranjang di menu mendorong `/checkout`. Tautan lama ke `/cart` tetap jalan lewat pengalihan; pada QR meja mati halaman tetap berhenti di pemberitahuan (`stale-table-qr`).
- Bayar di kasir (CASHAC) wajib selalu aktif, jadi default memilih channel pertama yang bukan CASHAC dan jatuh ke CASHAC hanya bila itu satu-satunya (`shownChannels`).
- Dulu `order.checkout_started` menyala saat halaman dibuka. Setelah penggabungan itu selalu menyala sekalian `order.cart_viewed`, jadi event dipindah ke saat tamu mulai memilih cara bayar, mengisi data, atau mengirim.

## Principles that apply

`docs/principles/process.md` (jalur berisiko: alur order), `testing.md` (tes DOM untuk perubahan halaman), `docs/CONTENT_STANDARDS.md` (teks tamu: hanya "Pesanan"/"Order" yang baru).

## Desain (Figcraft)

Papan `/mnt/project-files/desain-bayar/board-gabung-dan-sudah-bayar.html` (bagian gabungan). Masukan desainer menyusul di bagian 8 `rencana-gabung-checkout.md`.

## Units

1. **OrderItems**: ekstrak dari `CartExperience`; hapus `CartExperience` dan `useCartQuote`; `/cart` mengalihkan. Tes: `cart-offer-dom`, `cart-v2-dom`, `guest-item-note-dom`, `stale-table-qr`.
2. **Satu halaman**: `CheckoutExperience` memakai `OrderItems`, judul "Pesanan", tombol "Ubah ke keranjang" menjadi gulir ke daftar. Tes: `checkout-v2-dom`, `checkout-line-prices`, `checkout-price-changed-dom`.
3. **P1 default channel dan `checkout_started`**: `shownChannels`, `markStarted`. Tes: `checkout-v2.test.ts`, `checkout-v2-dom`.

## Definition of Done

- [ ] `/cart` mengalihkan ke `/checkout`; menu membuka `/checkout`.
- [ ] Jumlah, catatan, ubah pilihan, tambah menu, dan pasangan menu bekerja di halaman checkout.
- [ ] Baris yang harganya bergeser ditandai; pemberitahuan harga muncul sekali.
- [ ] Channel online pertama terpilih; Bayar di kasir hanya bila satu-satunya.
- [ ] `order.checkout_started` menyala satu kali, saat tamu mulai.

## Verification

`npx vitest run`, `tsc --noEmit`, `npx eslint src`; tangkapan layar 360 px setelah dev menerima perubahan.

## Rollout

Tanpa migrasi dan env baru. Rollback: revert PR. Setelah rilis, funnel PostHog `cart_viewed` ke `checkout_started` berubah arti (event kedua sekarang lebih terlambat): bandingkan dengan hati-hati.
