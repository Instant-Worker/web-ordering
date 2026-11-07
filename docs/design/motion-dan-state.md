# Motion dan state UI/UX

Aturan baku motion dan state untuk semua layar Servana: Order, Studio, Counter, dan CRM. Token dan kurva hidup di `docs/MOTION.md`; dokumen ini menjelaskan **kapan** animasi dipakai dan **state apa** yang wajib ada.

## Kapan motion dipakai

1. **Motion menjelaskan perubahan.** Bukan dekorasi: animasi memberitahu ke mana sesuatu pergi, apa yang hilang, elemen mana yang aktif, atau bahwa aksi berhasil.
2. **Gunakan token bersama.** Durasi, delay, dan kurva dari `docs/MOTION.md` (`var(--motion-*)`, `var(--ease-*)` di CSS; `motionDuration`, `motionEasing` dari `@/lib/motion` di skrip).
3. **Masuk dengan `enter`, keluar dengan `exit`.** Keluar satu langkah lebih pendek dari masuk.
4. **Animasikan `transform` dan `opacity`.** Hindari menganimasikan properti layout kecuali untuk baris yang melipat.
5. **Hormati reduced motion.** `motion.css` mengubah semua animasi dan transisi jadi perubahan instan untuk tamu dan staf yang memintanya. Motion dari skrip harus cek `prefersReducedMotion()` dan langsung ke state akhir. Foto dish animasi menampilkan still frame (ADR-013).
6. **Tidak ada yang menunggu motion.** Kontrol tetap bisa dipakai saat sesuatu beranimasi, dan exit yang menahan elemen di layar pakai token yang sama dengan animasi CSS-nya.

## State wajib

Setiap komponen interaktif dan surface yang mengambil data harus menampilkan state ini dengan jelas:

### Loading (memuat)
- Indikator: gunakan serving scene dari `ServingLoader` (cloche/wok/bowl, lihat `docs/MOTION.md`), bukan bare ring.
- Tombol: `ServingSpinner` di dalam tombol yang sudah menyebutkan aksinya.
- Durasi: loader fade in setelah `fast` (160 ms), jadi load cepat tidak menampilkan apa-apa.
- Reduced motion: scene menampilkan satu still frame.
- Aksesibilitas: `ServingLoader` adalah region `role="status"` dengan label; `ServingSpinner` silent kecuali diberi label.

### Error
- Tampilkan pesan error yang jelas dan spesifik, bukan "Terjadi kesalahan".
- Shake untuk form error: `motion-shake` keyframe, durasi `motionV2.shakeDuration` (200 ms), jarak `distanceV2.shake` (4 px).
- Reduced motion: tidak ada shake, border atau warna error langsung muncul.
- Sediakan aksi pemulihan jika memungkinkan ("Coba lagi", "Kembali").

### Success (sukses)
- Konfirmasi visual singkat: checkmark, warna sukses, atau toast.
- Durasi: `base` (240 ms) untuk toast, `pop` curve untuk feedback yang menonjol (angka naik, item mendarat).
- Jangan tahan layar: sukses ditampilkan, lalu flow berlanjut atau menutup.

### Empty (kosong)
- Tampilkan pesan dan ilustrasi yang menjelaskan kenapa kosong.
- Sediakan aksi berikutnya jika ada ("Tambah item pertama", "Kembali ke menu").
- Bukan error: empty state adalah kondisi valid, bukan kegagalan.

### Disabled (nonaktif)
- Opacity berkurang, cursor `not-allowed`, tidak bisa focus.
- Transisi `fast` (160 ms) saat berubah enabled/disabled.
- Berikan tooltip atau teks helper jika alasan disabled tidak jelas dari konteks.

### Offline
- Tampilkan indikator offline jelas (warna, ikon, pesan).
- Nonaktifkan aksi yang butuh network.
- Sediakan aksi offline jika memungkinkan (baca data cache, draft lokal).

## Pola umum

### Sheet dan modal
- Masuk: `emphasis` (320 ms), `enter` curve, rise dari bawah.
- Keluar: `base` (240 ms), `exit` curve.
- Backdrop: fade `base`, opacity 0.4–0.6.
- Trap focus saat terbuka, kembalikan focus ke trigger saat tutup.

### Toast dan notification
- Masuk: `base` (240 ms), `enter` curve, rise 24 px.
- Keluar: `fast` (160 ms), `exit` curve.
- Auto-dismiss setelah 4–6 detik kecuali error (butuh aksi manual).

### List dan card
- Item masuk bersama: stagger `40 ms` per item.
- Item keluar: `fast` (160 ms).
- Hover: `fast` (160 ms), `standard` curve, scale atau shadow.

### Tombol dan kontrol
- Press feedback: `press` (120 ms), scale 0.96 atau brightness.
- Toggle: `fast` (160 ms), `standard` curve.
- Focus ring: `fast` (160 ms), `standard` curve, jangan hilangkan outline.

### Data berubah
- Angka rupiah: `motionV2.amount` (300 ms), `pop` curve jika naik signifikan.
- Badge count: `pop` curve (0.34, 1.56, 0.64, 1) untuk feedback menonjol.
- Live update: `pulse` keyframe (1200 ms) sekali, border atau flash halus.

### Photo dan media
- Shared element: `motionV2.shared` (420 ms), `travel` curve.
- Flying to cart: `travel` (640 ms), `travel` curve.
- Gallery: `gallerySpring` (stiffness 260, damping 28, ~400 ms).

### Form dan input
- Error shake: 200 ms, 2 kali, 4 px (reduced motion: langsung border merah).
- Accordion: `motionV2.quick` (220 ms).
- Stepper: `motionV2.instant` (100 ms).

## Checklist implementasi

Sebelum merge PR yang mengubah UI:
- [ ] Semua state wajib (loading, error, success, empty, disabled) ada dan jelas.
- [ ] Motion pakai token dari `docs/MOTION.md`, tidak ada durasi atau curve hard-coded.
- [ ] Reduced motion dihormati (cek `prefersReducedMotion()` atau andalkan `motion.css`).
- [ ] Focus management benar (trap, restore, visible ring).
- [ ] Kontrol tetap usable saat animasi berjalan.
- [ ] Loading indicator pakai serving scene, bukan bare ring.
- [ ] Error message spesifik, bukan generic.
- [ ] Screenshot before/after di PR (F5, `docs/principles/frontend.md`).
