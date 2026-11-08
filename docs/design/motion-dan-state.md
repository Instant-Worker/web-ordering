# Aturan motion dan state UI/UX

Aturan baku untuk Servana Order, Studio, CRM dan Counter. Angka dan kurva ada di [`docs/MOTION.md`](../MOTION.md) (token di `src/app/motion.css` dan `src/lib/motion.ts`); loader di ADR-030. Dokumen ini menjawab dua hal yang tidak ada di sana: **kapan** gerak dipakai, dan **state apa saja** yang wajib ada di setiap komponen interaktif. Ringkasannya ada di `AGENTS.md`, bagian «UI/UX: motion dan state».

Desain: Figcraft https://figcraft.instantserver.dev/ (halaman «Refactor UI Order»). Bila sebuah komponen butuh spesifikasi gerak yang belum ada di Figcraft, minta thread Desain lewat koordinator sebelum menulis kode.

## 1. Kapan gerak dipakai

Gerak menjelaskan perubahan. Tidak ada alasan, tidak ada gerak.

| Kejadian | Gerak | Token |
| --- | --- | --- |
| Sentuhan pada tombol | Mengecil sedikit (`scale`), kembali saat dilepas | `press`, `standard` |
| Hover, warna, toggle, opsi terpilih | Perubahan warna atau opasitas | `fast`, `standard` |
| Elemen kecil muncul (chip, pesan, kartu, toast) | `opacity` + naik 8 sampai 12 px | `base`, `enter` |
| Elemen kecil pergi | `opacity` + turun sedikit | `base`, `exit` |
| Permukaan datang (sheet, dock, panel) | Naik dari bawah | `emphasis`, `enter` |
| Permukaan menutup | Turun dan memudar | `base`, `exit` |
| Daftar masuk bersamaan | Muncul berurutan | `stagger` (`--i`) |
| Sesuatu pindah tempat (dish ke keranjang) | Bergerak antar dua titik | `travel` |
| Angka atau total berubah | Berhitung atau membesar sebentar | `slow` atau `pop` |
| Menunggu lama | Loader dari `ServingLoader`; titik mengetik untuk balasan chat | `ambient` |
| Form ditolak | Getar `motion-shake`, sekali | token shake |

Aturan pakai:

1. Hanya `transform` dan `opacity`. Pengecualian: baris yang melipat hilang.
2. Durasi dan kurva selalu dari token (`var(--motion-*)`, `var(--ease-*)`, atau `@/lib/motion`). `tests/motion-tokens.test.ts` menggagalkan CI bila ada angka sendiri.
3. Datang memakai `enter`, pergi memakai `exit`, dan pergi lebih singkat dari datang.
4. Tidak ada gerak yang menahan tindakan pesanan. Tombol keranjang, checkout dan bayar aktif selama apa pun yang beranimasi; jangan menunda `onClick` demi animasi.
5. Loop berhenti sendiri bila tidak ada pekerjaan. Tidak ada animasi tak berujung tanpa alasan «sedang bekerja» atau «sedang live».
6. Satu layar, satu gerakan utama. Jangan menyalakan tiga hal sekaligus.

## 2. State wajib

Setiap komponen interaktif punya semua state di bawah ini, atau PR menyebut kenapa satu tidak berlaku. Tiap state punya teks (untuk pembaca layar) dan tampilan, bukan warna saja.

| State | Tampilan | Gerak |
| --- | --- | --- |
| Normal | Bentuk dasar | - |
| Fokus | Cincin fokus terlihat (`:focus-visible`) | Tanpa jeda |
| Ditekan | `scale` turun sedikit | `press` |
| Nonaktif | Pudar, kursor `not-allowed`, `disabled` atau `aria-disabled` | `fast` |
| Memuat | Loader atau placeholder yang sesuai (`ServingLoader`, `ServingSpinner` di tombol, `motion-shimmer` untuk daftar); `aria-busy`; kontrol tetap tidak bisa dikirim ganda | Muncul setelah `fast` agar muat cepat tak berkedip |
| Kosong | Kalimat yang berguna dan satu tindakan berikutnya, bukan layar kosong | `rise-in` sekali |
| Error | Pesan di tempat kejadian, dengan cara memperbaiki; `role="alert"` atau `aria-live` | Getar atau muncul `base`; tidak hilang sendiri |
| Sukses | Konfirmasi yang jelas (teks, ikon centang); `role="status"` | `pop` kecil, lalu tenang |

Pola umum:

- **Tombol yang memanggil server:** nonaktif + `ServingSpinner` selama menunggu, lalu sukses atau error di tempat yang sama. Jangan hanya menambah pesan di tempat lain.
- **Daftar yang berubah:** item baru masuk dengan `base`; item yang dihapus pergi dulu (`exit`), baru baris melipat.
- **Sheet dan dialog:** masuk `emphasis`, keluar `base`, fokus pindah masuk dan kembali ke pemicu, `Escape` menutup.
- **Chat:** pesan masuk dari sisinya, indikator mengetik selama menunggu jawaban, balasan baru digulir ke bawah dan dibacakan lewat `role="log"`.
- **Reduced motion:** `motion.css` mengubah semua animasi CSS jadi perubahan instan. Gerak lewat skrip memeriksa `prefersReducedMotion()` dan langsung ke keadaan akhir. Informasi tidak boleh hanya ada di dalam gerak: state tetap terbaca tanpa animasi.

## 3. Daftar periksa di PR

- [ ] Tidak ada durasi, kurva, atau `ease` yang ditulis sendiri.
- [ ] Hanya `transform` dan `opacity`.
- [ ] Reduced motion dicoba: semuanya tetap terbaca dan bisa dipakai.
- [ ] State memuat, error, sukses, kosong dan nonaktif ada atau dijelaskan kenapa tidak.
- [ ] Tombol checkout dan bayar tidak menunggu animasi.
- [ ] Tangkapan layar 390 px di PR (F5).

## 4. Status penerapan

| Area | Status |
| --- | --- |
| Servana Order v2 (menu, kustomisasi, keranjang, checkout, status) | Memakai token v2 (`docs/MOTION.md`). |
| Chat Kak Servi di web | Issue #1036: motion dan state lengkap. |
| Studio, tab Kak Servi | Tab dan formulir memakai token dasar; state penyimpanan dirapikan saat disentuh berikutnya. |
| CRM | Belum diaudit; mengikuti aturan ini saat layarnya disentuh berikutnya. |
| Servana Counter (Android) | Belum diaudit; angka untuk Compose ada di `docs/MOTION.md`. |
