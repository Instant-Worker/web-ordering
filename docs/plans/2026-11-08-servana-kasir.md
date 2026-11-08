# Servana Kasir, refaktor Counter (KSR-00, #1144)

## Problem

Counter dibuat untuk Sunmi V2, tetapi Nostro memakai V2 dan Sunmi T2 sekaligus. UI sekarang satu layar responsif yang belum dirancang untuk keduanya. Peran printer dan rute cetak disetel di server, sehingga tidak cocok dengan printer bawaan yang menempel pada satu perangkat. Tiket yang tertahan saat printer mati bisa tercetak sekaligus. Cangkang Android tidak mengikuti warna brand. Kasir belum bisa input stok atau menutup channel dari Counter.

## Research

- Cangkang Android adalah WebView tipis (ADR-022); semua layar ada di `src/components/counter`. Brand dibaca web dari `sync/pull` (`src/lib/counter/brand.ts`); `themes.xml` statis.
- Printer: satu `PrinterDriver` untuk escpos, sunmi, epson, star, imin (`COUNTER_PRINTING.md`). Peran printer dan `print_routes` di server (ADR-025).
- Suara: `src/lib/counter/sounds.ts` (Web Audio, lokal). API stok ada (`stock/movements`, `stock/counts`); `PATCH store-config` menerima `isPaused`, `pausedUntil`, dan `receiptFooter`; `store_channels.is_enabled` belum bisa diubah dari Counter.
- Industri (Square, Toast, Lightspeed, StoreHub): objek perantara (station atau profil) antara menu dan printer, penugasan per kategori, pratinjau routing.
- Persona: simulasi 1.000 owner (`servana-prd/`): offline 86%, QRIS/EDC 83%, shift dan kas 75%, tombol besar 70%, cetak per station 68%. Bukan wawancara kasir.

## Principles that apply

`process.md` (jalur berisiko: migrasi butuh kartu owner), `data-security.md` D2 (migrasi baru), gerbang kesiapan UI di `docs/prd/README.md`, `CONTENT_STANDARDS.md`, aturan kode ramping (buang kode lama).

## Desain (Figcraft)

Lembar «Counter» di file «Refactor UI Order», 42 frame: `{{FIG:Counter}}`. Spesifikasi: `servana-design/fase-berikutnya/README.md`.

## Keputusan

Lihat `docs/prd/servana-kasir.md` bagian 4 (keputusan 1 sampai 25) dan ADR-110.

## Units

1. Dokumen (PR ini).
2. Server KSR-02: migrasi station cetak dan penugasan item; job per perangkat per station. Perlu kartu owner.
3. Server KSR-04: detak perangkat dan alarm 10 menit.
4. Server KSR-07: endpoint saklar channel (izin, audit, hanya online).
5. KSR-09: variabel `buzzer`, penanda utama, `order_no` wajib.
6. Studio: Station cetak, pratinjau routing, perangkat terhubung.
7. Counter UI per layar (V2 dan T2), cangkang ikut brand, layar pelanggan T2, stok, toko.
8. KSR-11 (server, lalu UI): login lebih dulu, pasang perangkat di dalam app oleh akun berizin; buang kode pasang Studio dan skrip `counter:register-device`; tes keamanan (izin, pembatasan percobaan, audit).
9. KSR-12: reset kata sandi kasir oleh manajer atau owner dari Studio (tautan atur ulang, memperluas mekanisme admin platform).
10. KSR-10 (pembersihan, satu PR dengan migrasi station): hapus `print_routes`, peran dan driver printer di server, kolom kode pasang, `devices/pair`, skrip `counter:register-device`, tampilan kode di Studio, tes dan docs lama. Tidak ada perangkat aktif, jadi tanpa migrasi data. Menghapus tabel: kartu owner wajib. KSR-10 juga memuat: uji kesesuaian printer di perangkat nyata, buang `print_routes` dan peran printer lama.

## Definition of Done

- [ ] Tiap layar punya tampilan V2 dan T2 yang lolos kriteria aksesibilitas (target sentuh 56 px, kontras 4,5:1).
- [ ] Item tercetak di station-nya; item tanpa station tercetak di tiket terpisah «TANPA STATION» di station Kasir, kartu pesanan bertanda «Tanpa station», dan Studio menandai item itu. Cabang yang belum menugaskan satu item atau kategori pun tidak memakai tanda, tiket, maupun penanda itu: seluruh pesanan tercetak sebagai satu tiket biasa di station Kasir, sampai ada sedikitnya satu penugasan.
- [ ] Tiket lewat 10 menit tidak tercetak otomatis; alarm, warna, dan Cetak semua yang terlambat berfungsi.
- [ ] Struk memuat nomor pesanan dan penanda utama; footer memuat tanggal lengkap dan nama station.
- [ ] Kode lama (peran printer, `print_routes`) dibuang.
- [ ] Uji kesesuaian printer lulus di V2, T2, Epson, dan ESC/POS generik.

## Pembagian uji (owner, 8 Nov 2026)

Uji perangkat Sunmi nyata (printer, laci kas, layar kedua, kecerahan, daya, detak dengan layar mati) adalah urusan owner. Yang kami uji sendiri: tampilan dan perilaku di ukuran layar V2 (360x640, tegak) dan T (1280x800, mendatar) dengan Playwright (emulasi viewport): tiap layar tanpa luapan, target sentuh 56 px, kontras, kontras dengan tiga warna brand ekstrem, tangkapan layar untuk ditinjau owner dan desainer. Emulasi tidak menggantikan perangkat asli.

## Verification

Dokumen saja: `npx prettier --check` pada berkas yang berubah. Kode tiap unit: tsc, eslint, vitest; uji perangkat nyata untuk printer dan layar kedua.
