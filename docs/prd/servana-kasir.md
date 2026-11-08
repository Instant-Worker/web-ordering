# PRD Servana Kasir: refaktor Counter untuk Sunmi V2 dan T2

*Diperbarui 8 November 2026. Pemilik dokumen: PM ordering. Dibaca dan diperbarui oleh manusia dan agent. Issue: #1144 (KSR-00). Keputusan teknis: ADR-110 di `docs/DECISIONS.md`. Rencana: `docs/plans/2026-11-08-servana-kasir.md`.*

**Desain di Figcraft:** `{{FIG:Counter}}` (lembar «Counter», file «Refactor UI Order», 42 frame; tautan di `servana-design/figcraft-tautan.md`, tidak disalin ke repo).

## Matriks progres

| ID | Fitur | Status | Kode | Unit test | E2E | QA | Desain | Deploy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| KSR-01 | UI adaptif V2 dan T2, nama Servana Kasir, warna brand | Direncanakan | Belum | Belum | Belum | Belum | Disetujui owner 8 Nov | Belum |
| KSR-02 | Station cetak di Studio, penugasan per kategori, pratinjau routing | Direncanakan | Belum (migrasi, butuh kartu owner) | Belum | Belum | Belum | Disetujui owner 8 Nov | Belum |
| KSR-03 | Pemasangan lokal, cetak per perangkat, multi printer | Direncanakan | Belum | Belum | Belum | Belum | Disetujui owner 8 Nov | Belum |
| KSR-04 | Alarm tiket terlambat, Cetak semua yang terlambat, detak perangkat | Server di PR #1148 (migrasi 0166); UI belum | Server: detak, status printer, tiket terlambat, klaim manual. UI belum | Server: `tests/counter-heartbeat.test.ts` (25 tes, matriks izin) | Belum | Belum | Disetujui owner 8 Nov | Belum |
| KSR-05 | Suara pesanan baru khas Servana dan suara terlambat | Direncanakan | Belum | Belum | Belum | Belum | Disetujui owner 8 Nov | Belum |
| KSR-06 | Stok masuk dan keluar di Kasir | Direncanakan | Belum (API siap) | Belum | Belum | Belum | Disetujui owner 8 Nov | Belum |
| KSR-07 | Buka tutup toko dan saklar channel | Server dalam PR (UI belum) | Server: `PUT store-config/channels/:channel` (`store.channel`), tanpa migrasi; tutup sementara sudah ada (`store.update`). PIN manajer (keputusan 24) belum, ikut PR UI | Ada (matriks izin, audit, skop, offline) | Belum | Belum | Disetujui owner 8 Nov | Belum |
| KSR-08 | Layar pelanggan T2 | Direncanakan | Belum | Belum | Belum | Belum | Disetujui owner 8 Nov | Belum |
| KSR-09 | Struk dan tiket fleksibel: penanda utama, variabel buzzer | Kode dibuka (PR) | Struk: blok «Penanda utama», variabel `buzzer`, `station`, `date_long`, `order_no` wajib saat simpan, footer tanggal lengkap dan station; tiket: footer. Belum: pilihan penanda per tiket, nama station (menunggu KSR-02) | Ada | Tidak perlu | Belum | Sebagian | Belum |
| KSR-10 | Uji kesesuaian printer dan pembersihan kode lama | Direncanakan | Belum | Belum | Belum | Belum | Tidak perlu | Belum |
| KSR-11 | Login lebih dulu, pasang perangkat di dalam app, kode Studio dibuang | Direncanakan | Belum | Belum | Belum | Belum | Perlu frame | Belum |
| KSR-12 | Reset kata sandi kasir oleh manajer atau owner di Studio, lewat tautan atur ulang | Server di PR (UI menunggu gerbang) | Server: `createStaffPasswordResetLink`, tanpa migrasi (PR KSR-12, belum merge) | Ada (`tests/staff.test.ts`, `tests/rate-limits.test.ts`) | Belum | Belum | Perlu frame | Belum |

Gerbang kesiapan UI (`docs/prd/README.md`): alur persona, kasus tepi, panduan, rencana, dan ukuran keberhasilan ada di bagian di bawah dan di rencana; UI baru ditulis setelah papan ditinjau owner. Bagian server dan tes boleh lebih dulu. Persona kasir dan dapur belum ada, perlu dibuat sebagai simulasi.

Nama baru: Servana Kasir ("Counter" masih dipakai di dokumen ini untuk nama teknis).
Status: disetujui owner 8 Nov 2026 sebagai arah; belum ada kode. **[K]** = fakta dari kode atau docs, **[A]** = asumsi. Persona memakai data simulasi (1.000 persona owner, `servana-prd/`), bukan wawancara kasir.

## 1. Ringkasan
Counter tetap kasir dan dapur Servana, kini untuk dua perangkat sekaligus: **Sunmi V2** (tegak, satu kolom) dan **Sunmi POS T-series** (lebar, kolom ganda), dengan satu UI adaptif. Fungsi kasir tidak berubah. UI didesain ulang dari awal. Printer dikelola lewat **station cetak** di Studio.

## 2. Tujuan dan ukuran (usulan [A])
- Kasir menyelesaikan pesanan dan pembayaran dengan lebih sedikit ketukan; ukur ketukan per tugas dan waktu per pesanan di Nostro.
- Tiket dapur tidak hilang diam-diam: ukur persen tiket tercetak dalam 5 detik (target lama ADR-027) dan jumlah alarm terlambat per minggu.
- Tidak ada pembelian perangkat baru (V2 dan T-series sudah ada di Nostro).

## 3. Persona (simulasi, belum diuji dengan pengguna)
Kasir jam sibuk, kasir tenang, manajer toko, staf dapur, owner (hanya lewat Studio). Data owner: offline 86%, QRIS/EDC 83%, shift dan kas laci 75%, tombol besar 70%, cetak per station 68%; KDS 37%, mode gelap 18%. Persona kasir dan dapur perlu dibuat sebelum papan Figcraft.

## 4. Keputusan owner (8 Nov 2026)
1. Dua perangkat sekaligus, satu UI adaptif. Redesain dari awal oleh desainer.
2. Format struk dan tiket tetap di server (ADR-026), disalin ke perangkat untuk offline.
3. Lokal per perangkat: setup, apa yang dicetak (struk pelanggan, tiket dapur, atau keduanya), ukuran kertas, laci kas, jumlah salinan, pemasangan ke station.
4. Studio punya halaman **Station cetak** (Kasir, Dapur, Bar), per cabang; istilah "profil printer" diganti station (owner setuju, 8 Nov 2026). Penugasan **per kategori** dengan penyimpangan per item; item baru mengikuti station kategorinya; satu item boleh ke beberapa station. Perangkat dipasangkan ke station secara lokal. Satu perangkat boleh memegang beberapa station dan menggerakkan **lebih dari satu printer** (misalnya bawaan plus LAN), walau belum dipakai sekarang. Assign dibaca saat pesanan dibuat. Studio punya **pratinjau routing** (pilih item, lihat station dan perangkat tujuan, peringatan bila station belum punya perangkat), template awal per jenis usaha, dan tombol **Cetak uji** per station saat memasangkan.
5. Semua perangkat di sebuah station mencetak itemnya (cetak ganda boleh). Footer tiket: tanggal lengkap dan nama station.
6. Item tanpa station (diubah owner, 8 Nov 2026): tidak hilang. Item itu tercetak di tiket terpisah berjudul "TANPA STATION" (nomor pesanan, penanda utama, item) di station Kasir, dan kartu pesanan diberi tanda kecil «Tanpa station» (bukan banner, tidak memblokir). Studio juga menandai item tanpa station. Bila cabang tidak punya perangkat di station Kasir, tiket ikut aturan tiket terlambat. Station tanpa perangkat: tanpa banner.
7. Struk pelanggan punya station sendiri (laci kas di situ). Cetak ulang tetap bertanda CETAK ULANG. Void mengikuti station item.
8. Tiket belum tercetak 10 menit: tidak dicetak otomatis, tampil berwarna beda, suara peringatan terlambat (bisa diubah). Ada "Cetak semua yang terlambat" dengan konfirmasi jumlah. Studio menampilkan jumlah printer dan Counter yang terhubung.
9. Suara pesanan baru: nada khas Servana jadi bawaan; suara dan volume bisa diatur per perangkat.
10. Tanda "dari Kak Servi" (#1107) disembunyikan di Counter; ROB-10 unit 5 batal. Field `viaKakServi` di API boleh tetap.
11. Kode lama (peran printer, `print_routes`) dibuang bersih; UI Counter dan Studio ikut berubah. Migrasi butuh kartu persetujuan owner di PR.
12. Masuk dengan email dan kata sandi tetap (ADR-010); tanpa PIN kasir untuk masuk (owner, 8 Nov 2026); PIN manajer untuk aksi berisiko lain, lihat 24. Desain Counter dibuat di lembar Figcraft baru khusus Counter, untuk perangkat kecil (V2) dan besar (T2).
13. Nama yang terlihat pengguna: **Servana Kasir** (owner, 8 Nov 2026), menggantikan "Counter" di layar, ikon, Play Store, dan dokumentasi produk. Nama teknis tetap Counter (`id.servana.counter`, `/api/counter`, `counter_*`). Perlu pemeriksaan merek (DJKI) dan pembaruan GLOSSARY dan amandemen ADR-011. Desainer menampilkan nama di splash, ikon, dan header, dan membandingkan dengan kandidat Servana Pass pada papan yang sama.
14. Servana Kasir harus bisa **stok masuk dan keluar**: daftar dish, aktif/nonaktif, bentuk interaksi diserahkan ke desainer (owner, 8 Nov 2026). **[K]** API siap (`stock/movements`, `stock/counts`, `stock.settings`, izin `stock.manage`, stok masuk/keluar/buang/hitung ulang bisa offline); UI Counter belum ada. Usulan isi [A]: daftar dish dengan pencarian, masuk, keluar, buang, hitung ulang, tandai habis, batas stok rendah; hanya untuk pemegang `stock.manage`.
15. Servana Kasir harus bisa **buka dan tutup toko** dan **menyalakan atau mematikan channel** (dine-in, takeaway, delivery online) (owner, 8 Nov 2026). **[K]** Tutup sementara sudah ada di API (`PATCH store-config` `isPaused`/`pausedUntil`, izin `store.write`, hanya online). **[K]** Tabel `store_channels.is_enabled` ada, tetapi API Counter belum punya perintah untuk mengubahnya (hanya Studio): perlu endpoint baru dan izin. **[A]** Perlu diputuskan: izin siapa (manajer saja?), tercatat di audit, tamu yang sedang mengisi keranjang saat channel dimatikan (pesan jelas, bukan error), pesanan yang sudah masuk tidak terpengaruh, matikan hanya sampai tutup harian atau permanen, dan apakah dipakai saat offline (usul: hanya online).
16. Struk dan tiket fleksibel (owner setuju, 8 Nov 2026): pilihan **Penanda utama** per format (Meja, Buzzer, atau Antrean) tercetak besar di atas, untuk struk pelanggan dan tiket dapur; jika kosong jatuh ke urutan Buzzer, Meja, Antrean. Variabel `buzzer` ditambahkan ke template. **Nomor pesanan (order_no) wajib tercetak dan tidak bisa dihapus**, seperti daftar item dan total (ADR-026).
    Nomor antrean (owner, 8 Nov 2026): reset tiap hari per cabang (tanggal bisnis), dan kembali ke 1 setelah 4 digit (9999). Reset kata sandi kasir (KSR-12) memakai tautan atur ulang yang dikirim ke kasir, bukan kata sandi sementara.
17. Kontrak printer: satu antarmuka untuk Sunmi, Epson, Star, iMin, ESC/POS (sudah ada). Tambahkan **uji kesesuaian printer** dengan dokumen contoh yang sama di Sunmi V2, Sunmi T2, Epson, dan ESC/POS generik; perbedaan dicatat dan kontrak disesuaikan. Perlu perangkat nyata.
18. Hasil tinjauan desain (owner setuju): reset kata sandi kasir oleh manajer atau owner dari Studio menjadi unit tersendiri KSR-12 (tautan atur ulang untuk satu kasir, memakai mekanisme reset yang ada); saklar channel dikunci saat offline. **Stok tidak boleh minus** (owner): untuk menu yang stoknya dilacak, stok nol membuat menu otomatis tidak tersedia di semua channel (QR, WhatsApp, Kak Servi, Counter, takeaway, delivery), menggantikan saklar "otomatis habis"; penjualan dan Keluar manual tidak bisa melebihi stok; hitung ulang tidak di bawah nol. Offline: bila dua perangkat menjual unit terakhir, pesanan tetap diterima saat sinkron, stok dibatasi nol, selisih ditandai untuk manajer, dan kasir boleh membatalkan (void) salah satu item.
19. Tujuan utama refaktor UI: lebih enak dan mudah dipakai. Warna seluruh Counter (UI web dan cangkang Android) mengikuti brand color merchant di Studio (owner, 8 Nov 2026); warna status (terlambat, error, sukses) tetap tetap. Struk cetak hitam putih, hanya logo dan teks. Papan Figcraft "ROB WARNA BRAND" sudah ada untuk acuan.

20. Layar pertama email dan kata sandi, lalu perangkat dipasang ke cabang di dalam aplikasi oleh akun berizin kelola perangkat (owner, 8 Nov 2026). **Kode pasang dari Studio dibuang** (owner: tidak berfungsi), termasuk tampilan kodenya di Studio dan skrip `counter:register-device`. Kasir tanpa izin di perangkat baru melihat "minta manajer". Perangkat tetap tercatat di Studio dan bisa dicabut. Perlu endpoint "pasang lewat login" dan tes keamanan; mengubah ADR-010 dan ADR-017.
21. **Tidak ada perangkat aktif** (owner, 8 Nov 2026), jadi tabel dan kode lama dibuang tanpa jalur kompatibilitas dan tanpa migrasi data: `print_routes`, peran dan driver printer di server (`printers`), kolom kode pasang di `ordering_devices`, antrean job cetak lama, skrip `counter:register-device`, endpoint `devices/pair`, tampilan kode di Studio, beserta tes dan docs yang memakainya. Tabel pengganti (station, penugasan, perangkat dan station yang dipegangnya) dibuat di migrasi yang sama. Migrasi menghapus tabel, jadi tetap butuh kartu persetujuan owner di PR-nya (aturan: perubahan DB produksi).
22. **Kapan penugasan berlaku** (owner setuju, 8 Nov 2026): perubahan penugasan item ke station berlaku untuk pesanan baru; pesanan dan tiket yang sudah dibuat, termasuk cetak ulang, tetap memakai station saat dibuat. Offline memakai salinan penugasan terakhir sampai sinkron. Pemasangan perangkat ke station berlaku seketika di perangkat itu. Halaman penugasan menampilkan teks "Perubahan berlaku untuk pesanan berikutnya".
23. **Perangkat tercetak di footer** (owner, 8 Nov 2026): footer struk dan tiket memuat kode perangkat yang mencetak, supaya terlihat dicetak dari mana. Kode perangkat pendek dan terbaca (mis. POS-01), bukan UUID; ID lengkap tampil di profil perangkat (Counter dan Studio Perangkat). Kasir tercatat terpisah lewat «Dibuat oleh» dan nama kasir. Format kode: otomatis seperti POS-01 (huruf kapital dan angka, maksimal 8 karakter, nomor berikutnya yang kosong di cabang), bisa diubah manajer.
24. Aksi berisiko (tutup toko, matikan channel, buang dan hitung ulang stok) memakai PIN manajer (mekanisme ADR-057), bukan kata sandi ulang; semua aksi tercatat dengan nama pelaku dan kode perangkat (owner, 8 Nov 2026).
    PIN manajer bukan konsep baru, ini mekanisme yang sudah ada (ADR-057, `src/server/staff/pin.ts`, `src/server/counter/approvals.ts`), dipakai ulang tanpa perubahan aturan: PIN milik tiap orang (bukan per cabang), dibuat dan diganti di halaman staf Studio; disimpan sebagai hash di server, tidak pernah dicatat atau dikirim balik; 5 PIN salah berturut-turut mengunci PIN itu 15 menit, dan perangkat dibatasi 20 percobaan gagal per 15 menit; diperiksa online saja, sekali pakai; manajer lupa PIN: manajer lain memakai PIN-nya, atau owner mengatur ulang PIN di Studio; setiap percobaan (benar atau salah) tercatat di `manager_pin_attempts` dengan siapa, kapan, dan kode perangkat.
25. **Persyaratan keamanan dan uji dari QA** (`servana-qa/laporan/tinjauan-qa-prd-servana-kasir.md`, 32 butir): pasang lewat login dengan batas percobaan, kunci sementara, galat sama untuk email atau kata sandi salah, token perangkat di Keystore dengan kedaluwarsa, pencabutan dari Studio berlaku seketika termasuk perangkat offline; matriks izin diuji langsung ke API dan semua kueri bertumpu `merchant_id` dan `store_id`; audit tanpa kata sandi atau token di log; idempotensi job (satu pesanan, satu station, satu perangkat, tepat satu job) dan batas umur salinan penugasan offline; uji detak dengan layar mati satu jam (Doze); saklar channel menangani tamu yang sedang checkout, pembayaran yang sudah dibuat, Kak Servi dan Panggil staf, dan dua pengubah sekaligus; data lokal perangkat tanpa data pribadi tamu; uji layar belakang T2 di perangkat asli sebelum PR UI T2, QRIS tidak tampil sebelum penyedia pembayaran disetujui.

## 5. Ruang lingkup
Termasuk: UI Counter V2 dan T-series; station cetak di Studio; pemasangan lokal; alarm dan suara; pembersihan kode lama; warna brand di cangkang Android (**[K]** web sudah membaca brand dari `sync/pull`, cangkang masih statis).
Layar pelanggan kedua T-series (T2 punya layar depan dan belakang): MASUK lingkup (owner bertanya "bisa kita atur juga?", 8 Nov 2026). Isi usulan [A]: keranjang berjalan, total, kode QRIS, ucapan terima kasih dan logo/warna brand; tanpa data pribadi. Dinyalakan atau dimatikan lokal per perangkat. Secara teknis perlu Presentation API Android di cangkang (WebView kedua di layar kedua) atau SDK layar kedua Sunmi **[A, belum diuji di T2 asli]**. KDS (FASE3-01) dan Android Counter native tetap di luar lingkup. **[A]** Tidak pindah ke native: tetap WebView, kecuali ada bukti masalah.

## 6. Kasus tepi
Perangkat mati lalu hidup (tiket lama tidak banjir); dua perangkat satu station (cetak ganda disengaja); item tanpa station; ganti perangkat (pilih station dari daftar); ubah assign saat pesanan berjalan (pakai nilai saat dibuat); offline (template struk di snapshot, **perlu dicek engineering**); izin kurang; semua kanal pesanan (QR, Counter, WhatsApp, Kak Servi) lewat aturan sama; kertas habis atau printer error (status di detak perangkat). Detak perangkat: usul tiap 30 detik, hidup bila kurang dari 90 detik **[A]**.

## 7. Pecahan PR (tiap PR kecil ke main; bagian server dan tes lebih dulu)
1. Dokumen (PR ini): PRD, ADR-110, glosarium, rencana, ROADMAP. Closes #1144.
2. KSR-02 server: migrasi station cetak dan penugasan per kategori, job per perangkat per station. **Jalur berisiko, perlu kartu persetujuan owner.**
3. KSR-04 server: detak perangkat, status printer, alarm 10 menit. Kode: `src/server/counter/heartbeat.ts`; `POST devices/heartbeat`, `GET print-jobs/late`, `late` pada `GET print-jobs`, klaim `manual` (`docs/COUNTER_API.md`). Migrasi 0166 menambah kolom di `ordering_devices` (tanpa drop). Tiket terlambat: tiket dapur pertama (bukan cetak ulang) berstatus antre atau gagal sejak 10 menit; klaim `manual:false` (spooler baru) ditolak dengan alasan `late`, klaim `manual:true` butuh `order.create` atau `order.kitchen`, tanpa field (aplikasi lama) tetap diklaim seperti sekarang. UI (alarm, warna, suara, Cetak semua) menyusul di PR layar.
4. KSR-07 server: endpoint saklar channel di API Counter (izin dan audit). Dibuka sebagai PR dari cabang `claude/ksr-07-saklar-channel`.
5. KSR-09: variabel `buzzer`, penanda utama di template, `order_no` wajib.
6. Studio: Station cetak, pratinjau routing, jumlah perangkat terhubung (setelah gerbang UI).
7. Counter UI adaptif (KSR-01, 03, 05, 06, 07, 08) dalam PR kecil per layar, cangkang ikut brand.
8. KSR-11 (server, lalu UI): login lebih dulu, pasang perangkat di dalam app oleh akun berizin; buang kode pasang Studio dan skrip `counter:register-device`.
9. KSR-12: reset kata sandi kasir oleh manajer atau owner dari Studio. Server dan tes lebih dulu (tanpa migrasi, rencana `docs/plans/2026-11-08-ksr-12-reset-sandi.md`); layar Studio menunggu gerbang kesiapan UI.
10. KSR-10: uji kesesuaian printer di perangkat nyata, buang `print_routes` dan peran printer lama.

## 8. Panduan station cetak (untuk desainer dan teks bantuan)
Station dibuat berdasarkan fungsi, bukan perangkat: Struk Kasir, Dapur Panas, Dapur Dingin, Bar, Pengambilan. Satu station boleh dipakai banyak perangkat; satu perangkat boleh memegang banyak station. Nama station harus terbaca kasir, bukan "Printer 2".

## 9. Pertanyaan terbuka
- Asumsi PM yang belum dijawab eksplisit: "Tandai sudah ditangani" untuk tiket terlambat disertakan; alarm hanya di Studio dan Counter (tanpa WhatsApp); layar belakang T2 dirancang 1280x800 dan QRIS di layar pelanggan hanya desain sampai penyedia pembayaran disetujui.
- Wawancara kasir dan dapur nyata sebelum desain final (owner tidak punya waktu; uji pasca-rilis sebagai pengaman). Pemeriksaan merek DJKI untuk «Servana Kasir» (tugas owner).

Desain Servana Kasir disetujui owner 8 Nov 2026 (lembar «Counter», termasuk login dan pemasangan di app serta teks penugasan). Gerbang kesiapan UI: sisa halaman manual `docs/manual/` untuk Station cetak dan pemasangan perangkat, yang ditulis bersama PR UI-nya.

## 10. Cara memperbarui
Perbarui kartu dan `docs/ROADMAP.md` bersama setiap PR dibuka, digabung, atau keputusan berubah; cantumkan ID KSR di judul issue dan PR.

## 11. Riwayat
- 8 Nov 2026 (KSR-12, server): manajer atau owner membuat tautan atur ulang satu kali pakai untuk staf dari server (`createStaffPasswordResetLink`), memakai tabel dan halaman `/admin/reset/<token>` milik admin platform. Berlaku 2 jam, maksimal 10 tautan per jam per manajer, hanya untuk staf dalam jangkauan manajer (izin dan toko), tidak untuk diri sendiri, admin platform, atau akun yang juga bekerja di merchant lain. Mengganti kata sandi mengeluarkan akun dari semua perangkat; menonaktifkan staf mencabut tautan yang masih terbuka; percobaan tautan salah dibatasi 10 per 15 menit per alamat. Tanpa migrasi. Layar Studio belum ditulis: gerbang kesiapan UI belum terpenuhi.
- 8 Nov 2026: KSR-09 dikerjakan. Blok template «Penanda utama» (Meja, Buzzer, Antrean; kosong jatuh ke Buzzer, Meja, Antrean), variabel `buzzer`, `station`, `date_long`; `order_no` wajib saat menyimpan template dan dicetak otomatis bila template lama tak memuatnya; footer struk dan tiket memuat tanggal lengkap dan nama station (kosong sampai KSR-02). Tampilan tiket dapur di atas tidak berubah.
- 8 Nov 2026: dibuat dari diskusi PM ordering dengan owner (keputusan 1 sampai 25). Tanda «dari Kak Servi» (ROB-10 unit 5) dibatalkan di Counter.
- 8 Nov 2026: KSR-04 server (detak perangkat, status printer, tiket terlambat 10 menit) dibuka sebagai PR; UI belum.
