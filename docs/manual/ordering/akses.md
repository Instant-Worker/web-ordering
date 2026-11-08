# Cara membuka tiap fitur Ordering

Id di bawah sama dengan urutan baris domain ordering di `docs/manual/INDEX.md`: ORD-01 sampai ORD-18
pesanan tamu, ORD-19 sampai ORD-33 Counter, ORD-34 sampai ORD-63 Studio. `<slug>` adalah nama toko di
alamat tamu, mis. `warung-bu-ani`; `<merchant>` adalah nama yang sama di alamat Studio.

## Tiga titik awal

- **Tamu**: pindai QR di meja, atau buka tautan toko yang dibagikan kasir. Tidak perlu masuk.
- **Counter**: buka `/counter` di tablet kasir. Perangkat dipasangkan sekali, lalu kasir masuk dengan
  email dan sandi sendiri dan membuka shift.
- **Studio**: buka `/admin/login`, masuk dengan email dan sandi staf, lalu pilih toko bila akun
  memegang lebih dari satu. Menu kiri punya lima grup: **Hari ini**, **Menu**, **Cabang**, **Uang**,
  **Lainnya**. Halaman yang izinnya tidak dipegang tidak muncul di menu; alamatnya menjawab tidak
  ditemukan, bukan "Anda tidak boleh".

## Siapa yang boleh, dan apa yang tidak mereka lihat

- **Owner**: semua izin, semua halaman Studio dan semua layar Counter.
- **Manajer toko** (peran bawaan): menu, stok, meja, perangkat, shift, pesanan, laporan, laba rugi,
  biaya, tutup sementara, reservasi, dan pelanggan (hanya melihat). Tidak memegang izin mengubah menu,
  promo, pajak dan biaya, pembayaran, staf, atau merek; halaman itu tidak muncul di menunya. Bila akun
  dibatasi ke sebagian cabang, semua halaman hanya menampilkan cabang itu.
- **Kasir**: Jual, Pesanan, Reservasi, Shift, dan Pengaturan di Counter. Di Studio hanya grup **Menu**
  yang terbuka, dan hanya untuk dibaca.
- **Dapur**: Jual dibatasi (tanpa diskon, tanpa ubah harga) dan papan Pesanan. Tidak melihat uang,
  laporan, pelanggan, atau staf.
- **Tamu**: halaman `/order`. Tamu tidak pernah melihat harga modal, stok gudang, nama staf, atau
  pesanan tamu lain.

## Pesanan tamu

## ORD-01 Buka menu dari QR meja atau tautan

- **Peran:** tamu, tanpa masuk.
- **Langkah:** 1) pindai QR di meja, atau buka tautan toko; 2) halaman menu terbuka di
  `/order/<slug>/menu`; 3) pilih hidangan untuk mulai memesan.
- **URL:** `/order/<slug>/menu`
- **Keadaan awal:** toko aktif, punya menu berisi harga, dan **Tamu bisa memesan** menyala di
  Pengaturan. QR meja harus dibuat dari Studio, bukan ditulis tangan.
- **Kesalahan umum:** memakai QR meja yang mejanya sudah dihapus atau diganti. Tamu melihat **QR meja
  ini sudah tidak aktif. Minta QR baru ke kasir.**

## ORD-02 Pilih cabang saat satu tautan dipakai beberapa cabang

- **Peran:** tamu.
- **Langkah:** 1) buka tautan toko; 2) halaman **Pilih cabang** muncul; 3) pilih satu baris, atau
  tekan **Urutkan dari yang terdekat** lalu izinkan lokasi; 4) tekan **Pesan dari <cabang>**.
- **URL:** `/order/<slug>/stores`
- **Keadaan awal:** toko punya dua cabang aktif atau lebih.
- **Kesalahan umum:** mengira toko rusak karena satu tautan menanyakan cabang. Tautan dengan satu
  cabang langsung masuk menu; yang bertanya cabang memang tautan yang dipakai banyak cabang.

## ORD-03 Halaman sambutan sebelum menu

- **Peran:** tamu.
- **Langkah:** 1) buka tautan toko; 2) halaman sambutan tampil dengan nama, tagline, dan sapaan toko;
  3) tekan **Lihat menu** (atau **Pilih cabang** bila cabangnya banyak).
- **URL:** `/order/<slug>/welcome`
- **Keadaan awal:** di Studio, **Pengaturan → Toko → Link merchant dan toko membuka** disetel
  **Halaman sambutan dulu**. Tanpa itu tautan langsung ke menu.
- **Kesalahan umum:** mencari tombol untuk mematikan halaman sambutan di halaman tamu. Setelannya ada
  di Studio, bukan di halaman tamu, dan berlaku untuk semua tautan toko.

## ORD-04 Detail hidangan: pilihan wajib dan opsional, catatan

- **Peran:** tamu.
- **Langkah:** 1) di menu, ketuk satu hidangan; 2) lembar hidangan terbuka; 3) pilih pilihan bertanda
  **Wajib** (mis. **Pilih 1**) dan **Opsional**; 4) pada **Catatan untuk dapur** tekan **Tambah
  catatan** lalu **Simpan catatan**; 5) tekan **Tambah · <harga>**.
- **URL:** `/order/<slug>/menu` (lembar hidangan, tanpa alamat sendiri)
- **Keadaan awal:** hidangan punya pilihan di Studio, atau memang tanpa pilihan (**Tanpa pilihan
  tambahan**).
- **Kesalahan umum:** menutup lembar sebelum memilih pilihan wajib. Tombol tambah tetap menolak, dan
  tamu mengira menunya rusak padahal ada pilihan yang belum diisi.

## ORD-05 Keranjang: jumlah, total, lanjut ke pembayaran

- **Peran:** tamu.
- **Langkah:** 1) setelah menambah hidangan, tekan **Lihat keranjang**; 2) **Keranjang** terbuka;
  3) ubah jumlah dengan tombol tambah dan kurang, atau **Hapus dari keranjang**; 4) periksa
  **Subtotal** dan **Total**; 5) tekan **Lanjut**.
- **URL:** `/order/<slug>/cart`
- **Keadaan awal:** keranjang berisi minimal satu hidangan.
- **Kesalahan umum:** membuka keranjang di peramban lain atau setelah menu diubah. Keranjang tersimpan
  di peramban itu saja; pilihan yang sudah berubah di menu dikeluarkan dan tamu diminta menambahkannya
  lagi.

## ORD-06 Cara pesan: makan di tempat atau bawa pulang

- **Peran:** tamu.
- **Langkah:** 1) di halaman **Pembayaran**, bagian **Cara pesan**; 2) pilih **Makan di sini** atau
  **Bawa pulang**; 3) untuk bawa pulang, bagian **Waktu ambil** menawarkan **Sekarang** atau
  **Jadwalkan** lalu **Tanggal ambil** dan **Jam ambil**; 4) tekan **Kirim pesanan**.
- **URL:** `/order/<slug>/checkout`
- **Keadaan awal:** cabang menerima cara pesan itu. Toko bisa mematikan bawa pulang untuk semua cabang.
- **Kesalahan umum:** memilih **Bawa pulang** di cabang yang mematikannya. Pilihannya tidak muncul,
  dan pesanan ditolak dengan **Cara pesan ini sedang tidak tersedia.**

## ORD-07 Bayar di kasir (tunai)

- **Peran:** tamu.
- **Langkah:** 1) isi nama dan nomor HP bila diminta; 2) pada **Pembayaran**, pilih **Bayar di kasir**;
  3) tekan **Kirim pesanan**; 4) halaman berikut menampilkan **Nomor pesanan** dan **Tunjukkan nomor
  ini dan bayar di kasir**; 5) tamu membayar di kasir.
- **URL:** `/order/<slug>/checkout`, lalu `/order/<slug>/status/<nomor pesanan>`
- **Keadaan awal:** cabang mengizinkan bayar di kasir. Untuk pesanan meja, pesanannya masuk ke tagihan
  meja dan dibayar sekaligus saat selesai.
- **Kesalahan umum:** menutup halaman sebelum nomor pesanan tercatat. Nomornya juga dikirim ke WhatsApp
  bila nomor HP diisi; tanpa itu, tamu harus menyebut namanya ke kasir.

## ORD-08 Bayar online (Midtrans: QRIS, e-wallet, VA)

- **Peran:** tamu.
- **Langkah:** 1) di **Pembayaran** pilih **Pilih cara bayar**; 2) pilih QRIS, e-wallet, atau
  **Virtual account**; 3) tekan **Bayar <total>**; 4) selesaikan pembayaran di halaman Midtrans;
  5) kembali ke halaman **Menunggu pembayaran** — halaman berganti sendiri setelah pembayaran diterima.
- **URL:** `/order/<slug>/checkout`, halaman bayar Midtrans, lalu `/order/<slug>/status/<nomor pesanan>`
- **Keadaan awal:** Studio → **Pembayaran → Akun Midtrans** sudah diisi dan disimpan, dan metode itu
  aktif. Tanpa akun, tombol bayar online tidak muncul.
- **Kesalahan umum:** menganggap pesanan hilang karena halaman Midtrans ditutup. Pesanan berstatus
  **Menunggu pembayaran** sampai waktunya habis; tamu bisa menekan **Lanjutkan pembayaran** dari
  halaman status.

## ORD-09 Status pesanan: diterima, dimasak, siap

- **Peran:** tamu.
- **Langkah:** 1) setelah mengirim pesanan, halaman status terbuka; 2) **Status** berubah sendiri:
  **Diterima**, **Sedang disiapkan**, **Siap**.
- **URL:** `/order/<slug>/status/<nomor pesanan>`
- **Keadaan awal:** pesanan sudah terkirim dan halaman ini disimpan atau dibuka dari tautan struk dan
  pesan.
- **Kesalahan umum:** membuka status pesanan lama dari tautan yang sudah usang. Halaman menjawab
  **Pesanan tidak ditemukan**; minta tautan baru ke kasir.

## ORD-10 E-menu: lihat menu tanpa memesan

- **Peran:** tamu.
- **Langkah:** 1) buka tautan toko; 2) menu tampil seperti biasa; 3) tombol pesan tidak ada, dan
  halaman memberi kabar **Menu untuk dilihat** dengan **Pesan langsung ke kasir, ya.**
- **URL:** `/order/<slug>/menu`
- **Keadaan awal:** di Studio, **Pengaturan → Toko → Tamu bisa memesan** disetel **E-menu: tamu hanya
  melihat menu**.
- **Kesalahan umum:** mengira tautannya rusak karena tidak bisa memesan. E-menu memang hanya untuk
  dilihat; ubah setelan itu di Studio bila tamu harus bisa memesan.

## ORD-11 Kabar toko tutup sementara

- **Peran:** tamu.
- **Langkah:** 1) buka menu saat cabang dijeda atau tutup; 2) spanduk di atas menu memberi kabar
  **Pesanan online sedang dijeda** atau **Cabang sedang tutup**; 3) menu tetap bisa dilihat.
- **URL:** `/order/<slug>/menu`, `/order/<slug>/checkout`
- **Keadaan awal:** di Studio, **Tutup sementara** berisi jeda sekarang, tutup hari ini, atau jam tutup
  terjadwal.
- **Kesalahan umum:** mencoba mengirim pesanan lalu menyimpulkan datanya hilang. Pesanan ditolak
  dengan **Cabang sedang tutup, jadi pesanan belum bisa dikirim.**; keranjang tetap utuh.

## ORD-12 Kabar hidangan habis dan harga berubah saat bayar

- **Peran:** tamu.
- **Langkah:** 1) di menu, hidangan yang stoknya nol bertanda **Habis** dan tombolnya **Sedang habis**;
  2) bila harga berubah setelah masuk keranjang, halaman **Pembayaran** menampilkan **Harga atau biaya
  berubah. Periksa total baru sebelum mengirim.**; 3) periksa total lalu kirim.
- **URL:** `/order/<slug>/menu`, `/order/<slug>/checkout`
- **Keadaan awal:** stok dihitung di Studio → **Stok**, dan **Tandai habis di menu tamu saat stok 0**
  menyala.
- **Kesalahan umum:** tetap mengirim setelah hidangan habis. Pesanan ditolak dengan **Ada menu yang
  baru saja habis. Hapus dari keranjang lalu coba lagi.**

## ORD-13 Ganti bahasa Indonesia/Inggris

- **Peran:** tamu.
- **Langkah:** 1) di pojok atas halaman tamu, tekan **Ganti bahasa: ID EN**; 2) seluruh halaman tamu
  berganti bahasa untuk halaman itu.
- **URL:** semua halaman `/order/<slug>`
- **Keadaan awal:** tidak ada; tombol ini selalu ada di halaman tamu.
- **Kesalahan umum:** mengira nama menu ikut diterjemahkan. Nama dan label yang ditulis toko tetap
  seperti aslinya; hanya kalimat bawaan aplikasi yang berganti.

## ORD-14 Tagihan meja: lihat tagihan, minta tutup

- **Peran:** tamu di meja; kasir melihat tagihan yang sama di Counter → **Meja**.
- **Langkah:** 1) dari QR meja, buka menu lalu tautan bill; 2) **Bill meja** menampilkan semua ronde
  beserta **Subtotal**, **Diskon**, **Sisa bayar**; 3) tekan **Minta bill** bila ingin staf datang.
- **URL:** `/order/<slug>/bill` (hanya terbuka dari QR meja)
- **Keadaan awal:** QR meja aktif dan meja itu sudah punya pesanan.
- **Kesalahan umum:** membuka alamat bill dari tautan biasa tanpa QR. Halaman menjawab **Bill hanya
  bisa dilihat dari QR di meja.**; buka ulang dari QR di meja.

## ORD-15 Panggil kasir / minta bantuan

- **Peran:** tamu di meja; kasir menerima panggilan di Counter.
- **Langkah:** 1) dari halaman meja, tekan **Panggil pelayan**; 2) konfirmasi **Ya, panggil**;
  3) layar menampilkan **Pelayan dipanggil** sampai staf menandainya selesai.
- **URL:** `/order/<slug>/menu` (panel meja), memakai `POST /order/<slug>/service`
- **Keadaan awal:** QR meja aktif dan cabang menerima permintaan dari meja.
- **Kesalahan umum:** memanggil dari tautan yang bukan QR meja. Muncul **Pindai QR di meja untuk
  memanggil staf.**; panggilan tidak pernah sampai ke kasir.

## ORD-16 Reservasi meja dan tiket reservasi

- **Peran:** tamu; Owner dan Manajer toko mengatur reservasi di Studio, kasir melihatnya di Counter.
- **Langkah:** 1) di menu, tekan **Reservasi meja**; 2) pilih jumlah orang, **Tanggal**, dan **Jam**;
  3) isi **Nama** dan **Nomor HP**; 4) tekan **Pesan meja jam <jam>**; 5) halaman **Reservasi
  tercatat** memberi tautan tiket — simpan tautan itu.
- **URL:** `/order/<slug>/reservation`, tiket di `/order/<slug>/reservation/<token>`
- **Keadaan awal:** di Studio, reservasi cabang dinyalakan (Cabang → Meja & QR → **Reservasi meja**).
  Tanpa itu halaman menjawab **Belum menerima reservasi**.
- **Kesalahan umum:** membatalkan lewat menu toko, bukan lewat tiket. Pembatalan hanya dari tiket
  (**Batalkan reservasi**); tautan tiket yang hilang tidak bisa dicari sendiri oleh tamu.

## ORD-17 Struk dari tautan WhatsApp

- **Peran:** tamu, tanpa masuk.
- **Langkah:** 1) buka pesan WhatsApp dari toko; 2) tekan tautan struk; 3) halaman **Struk digital**
  menampilkan nomor pesanan, item, dan total.
- **URL:** `/order/<slug>/struk/<token>`
- **Keadaan awal:** struk digital dikirim lewat WhatsApp (Pengaturan → Toko → **Kirim struk digital
  lewat**) dan pesanan sudah dibayar.
- **Kesalahan umum:** memakai tautan dari pesan lama. Tautan lama menjawab **Struk tidak ditemukan**;
  minta tautan terbaru ke kasir.

## ORD-18 Halaman tautan rusak atau kedaluwarsa

- **Peran:** tamu.
- **Langkah:** 1) buka tautan pendek yang salah ketik atau sudah dihapus; 2) halaman **Tautan ini
  tidak bisa dibuka** tampil; 3) tekan **Lihat menu** untuk kembali ke menu toko.
- **URL:** `/order/<slug>/s`, `/order/<slug>/s/<kode>`
- **Keadaan awal:** tidak ada; halaman ini hanya muncul saat tautan tidak bisa dibuka.
- **Kesalahan umum:** mengira tokonya tutup. Halaman ini hanya soal tautan; menu toko tetap bisa
  dibuka dari tautan utama.

## Counter

## ORD-19 Pasangkan tablet dan atur printernya

- **Peran:** Owner atau Manajer toko (izin kelola perangkat). Kasir tidak bisa memasangkan; layar
  menyuruhnya meminta manajer.
- **Langkah:** 1) buka `/counter` di tablet; 2) halaman **Pasang perangkat ini** meminta **Email** dan
  **Kata sandi**; tekan **Masuk**; 3) pilih **Cabang** (bila lebih dari satu) dan isi **Nama perangkat**;
  tekan **Pasang perangkat**; 4) di halaman **Atur cetak perangkat ini** pilih station yang dipegang tablet ini, lalu
  **Tambah printer** (bawaan Sunmi, LAN, Bluetooth atau USB), pilih struk, tiket dapur, atau keduanya,
  dan tekan **Cetak uji**; 5) tekan **Selesai, mulai pakai**. Pengaturan yang sama ada di **Pengaturan → Printer di
  perangkat ini**.
- **URL:** `/counter`
- **Keadaan awal:** cabang sudah dibuat dan akunnya punya izin kelola perangkat. Tidak ada kode pasang.
- **Kesalahan umum:** salah ketik kata sandi berkali-kali. Akun terkunci sementara, sama seperti
  masuk biasa. Printer belum dipilih untuk sebuah station: tiket station itu tetap menunggu dan layar
  menampilkan **Belum ada printer untuk station ini**.

## ORD-20 Masuk dan buka shift

- **Peran:** Kasir; membuka shift butuh izin shift (Kasir dan Manajer toko memegangnya, Dapur tidak).
- **Langkah:** 1) setelah perangkat terpasang, halaman **Masuk sebagai kasir** meminta **Email** dan
  **Kata sandi**; 2) tekan **Masuk**; 3) halaman **Buka shift** meminta **Kas awal** — hitung uang di
  laci; 4) tekan salah satu angka cepat atau isi sendiri; 5) tekan **Buka shift**.
- **URL:** `/counter`
- **Keadaan awal:** akun staf dengan peran Kasir sudah dibuat lewat undangan, dan perangkat sudah
  dipasangkan ke cabang.
- **Kesalahan umum:** membuka shift dengan angka karangan. Kas awal yang tidak cocok dengan isi laci
  akan muncul sebagai selisih kas di **Shift kasir** Studio; hitung uangnya dulu.

## ORD-21 Jual: catat pesanan di kasir (termasuk tamu tanpa QR)

- **Peran:** Kasir, Manajer toko, Owner. Dapur tidak bisa menjual.
- **Langkah:** 1) menu kiri **Jual**; 2) cari hidangan di **Cari menu atau kode kasir** atau ketuk
  kartunya; 3) pada **Pesanan** di kanan, pilih **Jenis pesanan** dan **Meja** (atau **Tanpa meja
  (bayar sekarang)**); 4) isi **Nama pelanggan** dan **No. HP pelanggan** bila perlu; 5) tekan
  **Simpan, bayar nanti** untuk bayar kemudian, atau lanjut ke lembar bayar.
- **URL:** `/counter`, layar **Jual**
- **Keadaan awal:** shift sudah dibuka dan menu cabang berisi harga. Hidangan yang stoknya nol tampil
  **Habis**.
- **Kesalahan umum:** menutup lembar bayar sebelum uang diterima. Pesanan tersimpan belum lunas dan
  harus dilanjutkan dari menu **Pesanan**, bukan dibuat ulang.

## ORD-22 Papan pesanan: diterima, dimasak, siap, selesai

- **Peran:** Kasir dan Dapur.
- **Langkah:** 1) menu kiri **Pesanan**; 2) pilih tampilan **Papan**, **Daftar**, atau **Meja**;
  3) ketuk satu pesanan untuk membukanya; 4) ubah status mengikuti tombol di kartunya: **Baru** →
  **Dibuat** → **Siap diambil**.
- **URL:** `/counter`, layar **Pesanan**
- **Keadaan awal:** ada pesanan masuk hari ini, dari QR, kasir, atau aplikasi mitra.
- **Kesalahan umum:** mencari pesanan lama di tab yang salah. Tab **Belum selesai** hanya memuat
  pesanan berjalan; pesanan selesai pindah ke **Hari ini**.

## ORD-23 Bayar tunai dan kembalian

- **Peran:** Kasir, Manajer toko. Dapur tidak memegang izin menerima pembayaran.
- **Langkah:** 1) buka pesanan di **Jual** atau **Pesanan**, lalu lembar bayar; 2) di **Metode bayar**, pilih metode
  tunai (biasanya bernama **Tunai**); 3) isi **Uang diterima** atau tekan **Uang pas**; 4) periksa
  **Kembalian**; 5) tekan tombol terima tunai yang menyebut jumlahnya.
- **URL:** `/counter`, lembar bayar
- **Keadaan awal:** pesanan belum dibayar dan shift sudah dibuka.
- **Kesalahan umum:** menekan **Lunas** sebelum uang ada di tangan. Setelah lunas, pembatalan berubah
  jadi pengembalian dana yang harus dicatat di Studio → **Pembayaran**.

## ORD-24 Pesanan online masuk tanpa muat ulang halaman

- **Peran:** Kasir dan Dapur.
- **Langkah:** 1) biarkan layar **Pesanan** terbuka; 2) pesanan tamu masuk sendiri dan muncul di kolom
  **Baru**; 3) penanda di kanan atas berbunyi **Online**; 4) ketuk pesanan untuk mengerjakannya.
- **URL:** `/counter`, layar **Pesanan**
- **Keadaan awal:** perangkat terhubung internet. Tanpa internet penanda berbunyi **Offline** dan
  pesanan baru tidak masuk sampai sambungan pulih.
- **Kesalahan umum:** memuat ulang halaman terus-menerus karena mengira pesanan tidak masuk. Bila
  penanda berbunyi **Live terputus**, sambungannya yang bermasalah, bukan pesanannya.

## ORD-25 Nomor ponsel tamu saat bayar supaya masuk CRM

- **Peran:** Kasir.
- **Langkah:** 1) pada lembar bayar, bagian pelanggan; 2) isi **No. HP pelanggan (poin)** atau cari
  pelanggan yang sudah ada lewat **Cari**; 3) selesaikan pembayaran. Nomor itu yang menyambungkan
  pesanan ke kartu pelanggan.
- **URL:** `/counter`, lembar bayar
- **Keadaan awal:** program poin atau stempel aktif bila tamu harus langsung mendapat poin.
- **Kesalahan umum:** mengetik nomor dengan spasi dan tanda hubung yang salah. Nomor ditolak dengan
  **Nomor HP belum benar, misalnya 0812 3456 7890.**; pesanan tetap bisa dibayar tanpa poin.

## ORD-26 Meja: buka, pindah, gabung, tutup tagihan

- **Peran:** Kasir dan Manajer toko.
- **Langkah:** 1) menu kiri **Pesanan → Meja** untuk melihat semua meja dan isinya; 2) untuk membuka
  meja, buat pesanan di **Jual** lalu pilih mejanya; 3) ketuk meja untuk melihat rondenya, **Cetak
  bill**, dan **Tutup meja** setelah lunas; 4) **Cetak QR meja** dari lembar meja kosong.
- **URL:** `/counter`, layar **Pesanan → Meja**
- **Keadaan awal:** meja sudah dibuat di Studio → **Cabang → (nama cabang) → Meja & QR**.
- **Kesalahan umum:** mencari tombol pindah atau gabung meja. Di layar kasir `main` belum ada pindah
  dan gabung; yang ada hanya membuka meja lewat **Jual**, mencetak bill, dan menutup meja. Belum
  diverifikasi ke meja sungguhan.

## ORD-27 Diskon, harga bebas, batalkan, void, persetujuan atasan

- **Peran:** Kasir untuk diskon kecil dan pembatalan; di atas batas, atau untuk void, perlu PIN
  Manajer toko/Owner.
- **Langkah:** 1) di **Jual**, tekan **Diskon kasir**; 2) pilih **Persen** atau **Nominal**, isi
  besar dan **Alasan**; 3) tekan **Pakai diskon**; 4) untuk membatalkan, buka pesanan di **Pesanan**
  lalu **Batalkan pesanan** dan pilih alasannya; 5) bila muncul **Butuh izin manajer**, minta atasan
  memasukkan PIN persetujuannya.
- **URL:** `/counter`, lembar **Jual**, **Pesanan**
- **Keadaan awal:** batas diskon manual tanpa PIN diatur di Studio → **Pengaturan**. Batas bawaan
  membuat diskon di atasnya meminta PIN.
- **Kesalahan umum:** mengira PIN itu PIN masuk kasir. PIN persetujuan diatur terpisah di Studio →
  **Staf & izin → PIN persetujuan Anda**; tanpa PIN itu, diskon besar dan void tidak bisa disetujui.

## ORD-28 Reservasi: terima dan ubah

- **Peran:** Kasir dan Manajer toko.
- **Langkah:** 1) menu kiri **Reservasi**; 2) pilih **Hari ini** atau **Tampilkan** untuk tujuh hari
  ke depan; 3) ketuk satu reservasi; 4) tandai **Datang** atau **Tidak datang**.
- **URL:** `/counter`, layar **Reservasi**
- **Keadaan awal:** cabang menerima reservasi online dan sudah ada tamu yang memesan meja.
- **Kesalahan umum:** mencari reservasi di hari lain tanpa mengubah **Tampilkan**. Layarnya hanya
  memuat hari ini dan tujuh hari ke depan.

## ORD-29 Kas masuk/keluar dan tutup shift

- **Peran:** Kasir; mencatat kas dan menutup shift butuh izin shift (Dapur tidak).
- **Langkah:** 1) menu kiri **Shift**; 2) bagian **Kas masuk atau keluar**: pilih **Kas masuk** atau
  **Kas keluar**, isi **Jumlah** dan **Keterangan**, tekan **Catat**; 3) saat tutup, isi **Uang tunai
  yang dihitung di laci**; 4) periksa **Selisih** dan isi **Catatan** bila ada; 5) tekan **Tutup
  shift**, lalu **Cetak laporan shift** bila perlu.
- **URL:** `/counter`, layar **Shift**
- **Keadaan awal:** shift sedang terbuka di perangkat ini.
- **Kesalahan umum:** menutup shift tanpa menghitung laci. Selisih yang muncul bukan kesalahan
  aplikasi; angkanya masuk ke **Shift kasir** Studio untuk diperiksa atasan.

## ORD-30 Cetak: antrean cetak, printer, hasil printer

- **Peran:** Kasir dan Manajer toko.
- **Langkah:** 1) menu kiri **Pengaturan → Cetak**; 2) **Antrean cetak** memuat pekerjaan yang
  menunggu, gagal, atau perlu dicek; 3) **Printer** memuat printer cabang ini; 4) **Hasil printer
  layar** menampilkan struk dan tiket yang dicetak.
- **URL:** `/counter`, layar **Pengaturan → Cetak**
- **Keadaan awal:** printer sudah ditambahkan di Studio → **Cabang → (nama cabang) → Perangkat &
  printer**.
- **Kesalahan umum:** mengira pesanan hilang karena tidak ada struk. Tanpa printer, pesanan tetap masuk
  ke layar kasir; struknya bisa dicetak ulang dari pesanan.

## ORD-31 Papan pesanan, suara, dan pengaturan layar kasir

- **Peran:** Kasir (pengaturan ini milik perangkat, bukan toko).
- **Langkah:** 1) menu kiri **Pengaturan**; 2) bagian **Papan pesanan**: **Tampilkan kolom Dibuat**;
  3) bagian **Suara**: **Bunyi saat pesanan tamu masuk**, **Volume**, dan bunyi panggilan meja;
  4) bagian **Cetak**: **Cetak otomatis pesanan masuk** dan **Printer layar**.
- **URL:** `/counter`, layar **Pengaturan**
- **Keadaan awal:** tidak ada; pengaturan ini tersimpan di perangkat itu saja.
- **Kesalahan umum:** mengira setelan ini berlaku untuk semua tablet. Semuanya milik perangkat yang
  sedang dipakai; tablet lain harus disetel sendiri.

## ORD-32 Tutup hari

- **Peran:** Manajer toko dan Owner (izin Tutup hari). Kasir tidak memegangnya.
- **Langkah:** 1) di layar **Shift**, tekan **Tutup hari**; 2) periksa **Penjualan kotor** sampai
  **Penjualan bersih**; 3) isi **Kas dihitung**; 4) tekan **Laporan hari ini dan tutup hari**.
- **URL:** `/counter`, layar **Shift**
- **Keadaan awal:** semua shift cabang hari itu sudah ditutup.
- **Kesalahan umum:** menutup hari saat masih ada shift terbuka. Muncul **Tutup hari butuh izin Tutup
  hari. Minta Owner atau Manajer toko.** atau peringatan shift yang masih terbuka; tutup shiftnya
  dulu.

## ORD-33 Struk WhatsApp ke tamu

- **Peran:** Kasir.
- **Langkah:** 1) setelah pembayaran lunas, pada lembar bayar pilih **Kirim struk ke WA (no. HP)**;
  2) pilih pelanggan yang nomornya sudah tercatat, atau **Nomor lain**; 3) tekan kirim; 4) tamu
  menerima tautan struk.
- **URL:** `/counter`, lembar bayar
- **Keadaan awal:** di Studio → **Pengaturan → Toko**, **Kirim struk digital lewat** disetel
  **WhatsApp**, dan kanal WhatsApp tersambung.
- **Kesalahan umum:** mengira struk terkirim padahal nomornya belum ada. Isi nomor di lembar bayar
  dulu; bila gagal, layar berbunyi **Belum terkirim. Periksa internet lalu tekan lagi.**

## Studio

## ORD-34 Siapkan toko pertama kali (mulai)

- **Peran:** Owner.
- **Langkah:** 1) setelah mendaftar, halaman **Ceritakan usaha Anda** terbuka; 2) jawab **Jualan
  apa?**, **Berapa cabang?**, **Nama cabang pertama**, **Tamu memesan dengan cara apa?**; 3) simpan;
  4) tekan **Buka Ringkasan** untuk masuk Studio.
- **URL:** `/admin/mulai/<merchant>`
- **Keadaan awal:** akun Owner sudah dibuat lewat pendaftaran.
- **Kesalahan umum:** menutup halaman sebelum menyimpan. Semua jawaban masih bisa diubah nanti, tetapi
  tanpa menyimpannya cabang pertama belum dibuat dan menu belum punya tempat.

## ORD-35 Ringkasan penjualan hari ini

- **Peran:** Owner dan Manajer toko (izin laporan). Akun tanpa izin laporan tidak melihat menu ini.
- **Langkah:** 1) masuk Studio; 2) menu kiri **Hari ini → Ringkasan**; 3) kartu **Penjualan hari ini**
  memuat angka hari berjalan; 4) tekan **Lihat laporan** untuk rinciannya.
- **URL:** `/admin/m/<merchant>`
- **Keadaan awal:** minimal satu pesanan dibayar hari ini. Toko yang baru dibuka menampilkan nol.
- **Kesalahan umum:** mengira angkanya rusak karena nol di pagi hari. Hanya pesanan yang sudah dibayar
  yang dihitung; pesanan yang masih di meja atau belum lunas belum masuk.

## ORD-36 Ringkasan harian lewat WhatsApp

- **Peran:** Owner, dan hanya akun yang memegang semua cabang.
- **Langkah:** 1) menu kiri **Hari ini → Ringkasan WA**; 2) bagian **Penerima**: **Nomor saya** atau
  **Tambah nomor lain**; 3) tekan **Tambah dan kirim konfirmasi**; 4) atur **Jam kirim** dan cabang;
  5) tekan **Simpan**; 6) **Kirim contoh** untuk mencoba isi pesannya.
- **URL:** `/admin/m/<merchant>/ringkasan-harian`
- **Keadaan awal:** kanal WhatsApp tersambung dan nomor penerima sudah menyetujui lewat tautan
  persetujuan.
- **Kesalahan umum:** menunggu ringkasan tanpa membuka tautan persetujuan yang dikirim ke nomor itu.
  Nomor yang belum setuju tidak dikirimi, dan statusnya tertulis **Menunggu persetujuan** di daftar
  penerima.

## ORD-37 Pesanan: daftar dan detail

- **Peran:** Owner dan Manajer toko.
- **Langkah:** 1) menu kiri **Hari ini → Pesanan**; 2) saring dengan **Toko**, **Dari**, **Sampai**,
  **Cara pesan**, **Status pesanan**, **Status bayar**, **Metode bayar**, atau **No. pesanan**; 3) ketuk
  satu baris untuk detailnya; 4) **Ekspor CSV** untuk membawa daftarnya ke luar; 5) gunakan
  **Berikutnya** untuk halaman berikutnya.
- **URL:** `/admin/m/<merchant>/orders`
- **Keadaan awal:** ada pesanan di periode yang dipilih.
- **Kesalahan umum:** mengubah pesanan dari sini. Halaman ini untuk melihat; perubahan seperti
  pembatalan atau pembayaran dilakukan di Counter, dan halaman ini hanya mencatat **Sudah diubah**.

## ORD-38 Reservasi

- **Peran:** Owner dan Manajer toko.
- **Langkah:** 1) menu kiri **Hari ini → Reservasi**; 2) pilih **Cabang**; 3) daftar reservasi cabang
  itu terbuka per tanggal.
- **URL:** `/admin/m/<merchant>/reservations`
- **Keadaan awal:** cabang menerima reservasi online. Toko tanpa cabang aktif menampilkan **Belum ada
  cabang aktif yang bisa Anda kelola.**
- **Kesalahan umum:** mencari satu daftar untuk semua cabang. Halaman ini memang per cabang; ganti
  pilihan **Cabang**.

## ORD-39 Tutup sementara

- **Peran:** Owner dan Manajer toko (izin ubah toko).
- **Langkah:** 1) menu kiri **Hari ini → Tutup sementara**; 2) pilih **Jeda sekarang**, **Tutup hari
  ini**, atau **Tutup terjadwal**; 3) isi pesan untuk tamu bila perlu; 4) untuk membuka lagi tekan
  **Buka sekarang** pada barisnya.
- **URL:** `/admin/m/<merchant>/closures`
- **Keadaan awal:** cabang sudah dibuat.
- **Kesalahan umum:** mengira jeda menghentikan kasir. Yang berhenti hanya pesanan online dari tamu;
  kasir tetap bisa mencatat pesanan di Counter.

## ORD-40 Menu: daftar, tambah, ubah, sorotan, tag

- **Peran:** Owner mengubah; Manajer toko hanya melihat karena tidak memegang izin mengubah menu;
  Kasir melihat daftar.
- **Langkah:** 1) menu kiri **Menu → Menu**; 2) **Tambah menu** untuk item baru; 3) ketuk item untuk
  membuka editornya; 4) **Unggulan & jadwal** untuk sorotan; 5) **Label item** untuk label yang
  disaring tamu.
- **URL:** `/admin/m/<merchant>/menu` (+ `/new`, `/<dishId>`, `/highlights`, `/tags`)
- **Keadaan awal:** minimal satu kategori. Item tanpa kategori tampil **Belum tampil di menu tamu:
  pilih kategori**.
- **Kesalahan umum:** menyimpan item tanpa harga atau kategori lalu mengira tidak muncul di menu tamu.
  Item seperti itu memang disimpan, tetapi belum tampil ke tamu.

## ORD-41 Impor menu dari berkas

- **Peran:** Owner (izin mengubah menu).
- **Langkah:** 1) **Menu → Menu**; 2) tekan **Import dari foto menu**; 3) halaman **Masukkan menu**
  terbuka; 4) pilih salah satu: unggah foto lalu **Baca menu**, atau unggah **File CSV dari Excel atau
  Google Sheets**; 5) periksa hasil bacaannya (**Nama**, **Harga (Rp)**, **Kategori**, **Deskripsi**)
  sebelum disimpan; 6) bila malas, pilih **Tambah item satu per satu**.
- **URL:** `/admin/m/<merchant>/menu/import`
- **Keadaan awal:** foto menu yang jelas atau berkas CSV dengan kolom nama, harga, kategori,
  deskripsi. Kategori boleh kosong.
- **Kesalahan umum:** menyimpan hasil bacaan tanpa memeriksa harga. Foto yang buram menghasilkan harga
  yang salah baca, dan item yang tersimpan langsung tampil di menu tamu; periksa tiap baris dulu.

## ORD-42 Stok: bahan dan ketersediaan (Habis)

- **Peran:** Owner dan Manajer toko; Kasir hanya memakai tombol **Habis** di menu.
- **Langkah:** 1) menu kiri **Menu → Stok**; 2) tab **Barang jadi** untuk menghitung stok menu, atau
  **Bahan & resep** untuk bahan; 3) **Mulai hitung stok** lalu isi jumlah; 4) **Peringatan dan habis
  otomatis**: **Beri tanda menipis saat sisa** dan **Tandai habis di menu tamu saat stok 0**; 5)
  **Simpan pengaturan**.
- **URL:** `/admin/m/<merchant>/stock`, `/stock/ingredients`
- **Keadaan awal:** menu sudah berisi item. Toko tanpa menu yang dihitung menampilkan **Belum ada menu
  yang dihitung stoknya.**
- **Kesalahan umum:** mengharap menu tamu ikut habis tanpa menyalakan **Tandai habis di menu tamu saat
  stok 0**. Tanpa centang itu, stok nol hanya tercatat di Studio dan tamu tetap bisa memesan.

## ORD-43 Banner di halaman tamu

- **Peran:** Owner mengubah, Manajer toko melihat (izin baca menu).
- **Langkah:** 1) menu kiri **Menu → Banner**; 2) **Buat banner**; 3) isi gambar, judul, dan tujuan
  tautannya; 4) simpan dan atur urutannya.
- **URL:** `/admin/m/<merchant>/banners` (+ `/baru`, `/<bannerId>`)
- **Keadaan awal:** gambar banner sudah disiapkan. Tanpa banner, halaman tamu tampil tanpa geseran
  promo.
- **Kesalahan umum:** mengunggah gambar sebelum penyimpanan gambar diaktifkan di server. Halaman
  menjawab **Upload gambar belum diaktifkan di server ini.**; banner tidak bisa dibuat.

## ORD-44 Promo otomatis

- **Peran:** Owner; peran bawaan Manajer toko tidak memegang izin promo.
- **Langkah:** 1) menu kiri **Menu → Promo**; 2) **Buat promo**; 3) isi syarat (menu, waktu, minimal
  belanja) dan potongannya; 4) simpan. Promo aktif dihitung ulang saat tamu mengirim pesanan.
- **URL:** `/admin/m/<merchant>/promotions` (+ `/new`, `/<promotionId>`)
- **Keadaan awal:** menu dan harga sudah ada.
- **Kesalahan umum:** mengharap promo langsung terlihat di keranjang. Keranjang tamu menulis **Promo
  dihitung ulang saat pesanan dikirim.**; angka pastinya baru muncul di total akhir.

## ORD-45 Saran tambahan

- **Peran:** siapa pun yang boleh melihat pelanggan (izin CRM); mengubah butuh izin ubah.
- **Langkah:** 1) menu kiri **Menu → Saran tambahan**; 2) **Saran Anda** memuat aturan yang ada;
  3) buat saran: **Nama saran**, **Jenis**, **Muncul saat keranjang berisi**, **Menu yang
  ditawarkan**, **Judul yang dilihat tamu**; 4) atur **Prioritas** dan **Aktif**; 5) simpan.
- **URL:** `/admin/m/<merchant>/saran-tambahan`
- **Keadaan awal:** menu berisi hidangan yang mau ditawarkan dan dipasangkan.
- **Kesalahan umum:** memasangkan dua menu dalam satu kategori. Pemasangan butuh minimal dua kategori;
  tanpa itu halaman menulis **Butuh minimal dua kategori untuk memasangkan.**

## ORD-46 Cabang: daftar, tambah, salin, detail

- **Peran:** Owner dan Manajer toko (izin baca dan ubah toko).
- **Langkah:** 1) menu kiri **Cabang → Cabang**; 2) **Tambah cabang** untuk cabang baru; 3) **Salin ke
  cabang** untuk menyalin menu dan pengaturan; 4) ketuk satu cabang untuk **Cara pesan**, mode pesanan,
  dan pengaturan cabangnya.
- **URL:** `/admin/m/<merchant>/stores` (+ `/baru`, `/salin`, `/<storeId>`)
- **Keadaan awal:** toko sudah berdiri dengan minimal satu cabang.
- **Kesalahan umum:** mengira semua isi cabang ikut tersalin. Yang tidak boleh disalin disebutkan di
  halaman salin (**Tidak disalin, karena akun pembuatnya tidak punya izinnya**); sisanya harus diisi
  sendiri.

## ORD-47 Meja dan QR per cabang

- **Peran:** Owner dan Manajer toko.
- **Langkah:** 1) menu kiri **Cabang → Meja & QR**; 2) bila cabangnya satu, halaman meja cabang itu
  langsung terbuka, bila banyak pilih cabangnya dulu; 3) isi jumlah meja lalu **Simpan meja**;
  4) **Cetak semua QR cabang ini**; 5) **QR bawa pulang** untuk satu QR tanpa meja.
- **URL:** `/admin/m/<merchant>/stores/<storeId>/meja`
- **Keadaan awal:** cabang aktif. Meja yang belum dibuat menampilkan **Belum ada meja. Isi jumlah meja
  di atas untuk membuat QR-nya.**
- **Kesalahan umum:** memakai QR lama setelah meja diubah nomornya. QR yang tercetak mengikuti nomor
  meja saat dicetak; cetak ulang setelah mengganti nomor.

## ORD-48 Perangkat kasir per cabang

- **Peran:** Owner dan Manajer toko (izin kelola perangkat).
- **Langkah:** 1) menu kiri **Cabang → Cabang**, ketuk cabangnya, lalu tab **Perangkat & printer**;
  2) lihat perangkat yang sudah terpasang dan nonaktifkan yang hilang atau diganti; 3) perangkat baru
  dipasang di tabletnya sendiri (lihat ORD-19), bukan di Studio; 4) printer diatur di tablet.
- **URL:** `/admin/m/<merchant>/stores/<storeId>/devices`
- **Keadaan awal:** cabang aktif dan akun kasirnya sudah ada. Tanpa akun, halaman menyarankan **Undang
  kasir di Staf**.
- **Kesalahan umum:** mencari tombol tambah perangkat di Studio. Perangkat muncul di daftar setelah
  dipasang di tablet.

## ORD-49 Form pesanan tambahan

- **Peran:** Owner dan Manajer toko.
- **Langkah:** 1) menu kiri **Cabang → Form pesanan**; 2) **Form baru**; 3) isi pertanyaan dan
  wajib/tidaknya; 4) simpan; 5) pasang form itu ke mode pesanan di halaman cabang.
- **URL:** `/admin/m/<merchant>/forms`
- **Keadaan awal:** belum perlu apa pun; toko baru menampilkan **Belum ada form. Buat yang pertama di
  bawah.**
- **Kesalahan umum:** mengira form langsung muncul ke tamu. Form baru dipakai setelah dipasang di
  **Cara pesan** sebuah cabang.

## ORD-50 Laporan penjualan

- **Peran:** Owner dan Manajer toko.
- **Langkah:** 1) menu kiri **Uang → Laporan**; 2) pilih cabang dan periode; 3) **Tampilkan**;
  4) bagian **Penjualan bersih per hari**, **Per item menu**, **Per cara bayar**, **Per cara pesan**;
  5) **Lihat pesanan** untuk daftar pesanannya.
- **URL:** `/admin/m/<merchant>/sales`
- **Keadaan awal:** ada pesanan lunas di periode itu. Tanpa itu muncul **Belum ada penjualan di
  periode ini**.
- **Kesalahan umum:** mengharap pesanan yang belum dibayar ikut terhitung. Halaman ini menulis
  **Penjualan masuk laporan setelah pesanannya dibayar.**

## ORD-51 Laba rugi

- **Peran:** Owner dan Manajer toko.
- **Langkah:** 1) menu kiri **Uang → Laba rugi**; 2) pilih **Cabang**, **Dari**, **Sampai**;
  3) **Tampilkan**; 4) periode cepat tersedia; 5) **Ekspor CSV** untuk dibawa ke luar.
- **URL:** `/admin/m/<merchant>/profit`
- **Keadaan awal:** harga modal atau resep menu sudah diisi. Menu tanpa itu muncul sebagai **Lengkapi
  resep**.
- **Kesalahan umum:** mengira labanya terlalu besar. Laba dihitung dari harga modal yang tercatat; menu
  yang belum punya resep dihitung tanpa biaya bahan.

## ORD-52 Biaya operasional

- **Peran:** Owner dan Manajer toko yang memegang izin biaya.
- **Langkah:** 1) menu kiri **Uang → Biaya operasional**; 2) **Catat biaya**: tanggal, jenis, jumlah,
  keterangan; 3) simpan; 4) **Biaya tercatat** memuat daftar yang bisa diubah atau dihapus.
- **URL:** `/admin/m/<merchant>/costs`
- **Keadaan awal:** cabang sudah dibuat.
- **Kesalahan umum:** mengira biaya di sini mengubah kas shift. Biaya ini hanya masuk hitungan laba
  rugi; uang laci dicatat di layar **Shift** Counter.

## ORD-53 Shift kasir dan selisih kas

- **Peran:** Owner dan Manajer toko (izin laporan). Label shift butuh izin ubah status.
- **Langkah:** 1) menu kiri **Uang → Shift kasir**; 2) saring **Cabang**, **Dari**, **Sampai**;
  3) **Tampilkan**; 4) buka satu shift untuk melihat transaksinya; 5) **Ambang peringatan** mengatur
  kapan sebuah shift ditandai.
- **URL:** `/admin/m/<merchant>/anomalies`, `/anomalies/<shiftId>`
- **Keadaan awal:** sudah ada shift tertutup dengan selisih atau pembatalan.
- **Kesalahan umum:** mengira tanda peringatan berarti kecurangan. Tanda muncul karena aturan ambang
  (selisih kas, diskon manual, item dibatalkan), dan shift tanpa selisih tidak ditandai.

## ORD-54 Pembayaran: refund dan selisih

- **Peran:** Owner (izin pengaturan pembayaran).
- **Langkah:** 1) menu kiri **Uang → Pembayaran**; 2) bagian **Refund menunggu** memuat pesanan yang
  perlu dikembalikan; 3) catat pengembaliannya lalu **Tandai sudah direfund**; 4) bagian **Akun
  Midtrans**: pilih **Sandbox (uji coba)** atau **Production**, isi kunci, lalu **Simpan akun
  Midtrans**.
- **URL:** `/admin/m/<merchant>/payments`
- **Keadaan awal:** ada pembayaran yang dibatalkan atau dikembalikan. Tanpa itu daftar refund kosong.
- **Kesalahan umum:** memakai kunci sandbox di toko sungguhan. Pembayaran asli tidak akan masuk;
  kembalikan ke **Production** dan isi kunci produksi.

## ORD-55 Pajak dan biaya tambahan

- **Peran:** Owner (izin pengaturan biaya).
- **Langkah:** 1) menu kiri **Uang → Pajak & biaya**; 2) buat biaya: **Nama di struk**, **Kode**,
  **Jenis**, **Besar biaya**, **Berlaku untuk**; 3) atur **Urutan hitung**; 4) simpan.
- **URL:** `/admin/m/<merchant>/charges`
- **Keadaan awal:** tidak ada; toko baru menampilkan **Belum ada pajak atau biaya. Harga menu adalah
  harga akhir.**
- **Kesalahan umum:** mengira **Kode** bisa diubah belakangan. Kodenya tidak bisa diubah setelah
  disimpan; buat biaya baru bila salah.

## ORD-56 Brand: logo, warna, identitas

- **Peran:** Owner mengubah; Manajer toko hanya melihat.
- **Langkah:** 1) menu kiri **Lainnya → Brand**; 2) pilih brand pada **Pilih brand yang diubah**;
  3) isi **Nama, warna dan font**, **Logo utama**, **Ikon persegi**, **Logo struk**; 4) **Foto sampul
  per toko**; 5) **Simpan brand toko**.
- **URL:** `/admin/m/<merchant>/brand`
- **Keadaan awal:** toko punya minimal satu brand. Toko tanpa brand yang cocok menampilkan **Brand ini
  tidak ditemukan.**
- **Kesalahan umum:** mengira unggahan gambar langsung tersimpan sebelum server disiapkan. Halaman
  menjawab **Upload gambar belum diaktifkan di server ini.**; simpan teks dulu, gambar menyusul.

## ORD-57 Struk: template dan isi

- **Peran:** Owner mengubah; Manajer toko melihat pratinjaunya.
- **Langkah:** 1) menu kiri **Lainnya → Struk**; 2) **Susunan struk**: **Tambah blok** dan atur
  urutannya; 3) isi teks, logo, dan variabel; 4) **Pratinjau struk**; 5) **Simpan struk**, atau
  **Pakai template utama** untuk kembali.
- **URL:** `/admin/m/<merchant>/receipt`
- **Keadaan awal:** ada cabang aktif untuk dijadikan contoh. Tanpa itu muncul **Toko ini tidak
  ditemukan.**
- **Kesalahan umum:** mengira pratinjau sama persis dengan kertas printer. Lebar kertas printer
  berbeda; yang tercetak mengikuti printer di cabang, jadi periksa hasil cetak sungguhan sekali.

## ORD-58 Staf, peran, dan izin

- **Peran:** Owner (izin kelola staf).
- **Langkah:** 1) menu kiri **Lainnya → Staf & izin**; 2) **Undang staf**: isi **Email**, **Nama**,
  **Peran**, lalu kirim; 3) **Peran & izin** untuk membuat atau mengubah peran; 4) **Simpan akses** pada
  staf untuk membatasi cabangnya; 5) **Nonaktifkan** untuk memutus akses.
- **URL:** `/admin/m/<merchant>/staff`, `/staff/roles`
- **Keadaan awal:** akun Owner sudah ada. Staf baru masuk setelah membuka tautan undangan.
- **Kesalahan umum:** mengira undangan langsung membuat akun. **Link berlaku 7 hari dan hanya untuk
  email yang Anda isi**; staf yang belum membukanya tampil **Menunggu diterima**.

## ORD-59 PIN kasir

- **Peran:** Owner, dan tiap staf untuk PIN-nya sendiri.
- **Langkah:** 1) menu kiri **Lainnya → Staf & izin**; 2) **PIN persetujuan Anda**; 3) isi **PIN baru**
  dan **Ulangi PIN**; 4) simpan. PIN ini dipakai saat Counter meminta **Butuh izin manajer**.
- **URL:** `/admin/m/<merchant>/pin`
- **Keadaan awal:** akun staf dengan izin persetujuan (diskon, batal, void).
- **Kesalahan umum:** memakai PIN ini untuk masuk Counter. Ini PIN persetujuan, bukan sandi; masuk
  Counter tetap dengan email dan sandi.

## ORD-60 Pengaturan toko

- **Peran:** Owner mengubah; Manajer toko melihat sebagian besar setelan toko.
- **Langkah:** 1) menu kiri **Lainnya → Pengaturan**; 2) pilih tab **Pengaturan semua toko** atau
  **Toko**; 3) bagian penting: **Mode Servana Order** (tamu bisa memesan, E-menu, item habis, catatan),
  **Pesanan masuk**, **Nomor pesanan**, **Struk**, **Link merchant dan toko membuka**; 4) simpan.
- **URL:** `/admin/m/<merchant>/settings`
- **Keadaan awal:** cabang sudah dibuat.
- **Kesalahan umum:** mengira setelan ini per cabang. Sebagian berlaku untuk semua cabang, dan
  perubahannya langsung terasa di halaman tamu.

## ORD-61 Halaman integrasi (informasi, publik)

- **Peran:** publik, tanpa masuk. Tidak ada yang mengubahnya dari Studio.
- **Langkah:** 1) buka `/integrasi` di peramban; 2) halaman informasi integrasi Servana terbuka;
  3) tidak ada tombol yang mengubah data toko.
- **URL:** `/integrasi`
- **Keadaan awal:** tidak ada.
- **Kesalahan umum:** mencari halaman ini dari menu Studio. Ini halaman situs, bukan halaman toko, dan
  tidak memuat data merchant mana pun.

## ORD-62 Platform: daftar merchant, admin, orang, aktivitas

- **Peran:** admin platform, bukan staf toko.
- **Langkah:** 1) masuk dengan akun admin platform; 2) **Konsol platform** terbuka; 3) tab **Semua
  merchant dan toko**, **Admin platform**, **Akun staf**, **Halaman aktivitas**; 4) **Tambah merchant**
  untuk membuat toko baru.
- **URL:** `/admin/platform`, `/admin/platform/admins`, `/admin/platform/people`,
  `/admin/platform/activity`
- **Keadaan awal:** akun itu harus admin platform. Staf toko biasa tidak melihat konsol ini.
- **Kesalahan umum:** memakai akun Owner untuk membuka konsol. Alamatnya tidak terbuka untuk staf toko;
  admin platform diundang dari **Admin platform → Undang admin platform**.

## ORD-63 Masuk, daftar, undangan, atur ulang sandi

- **Peran:** semua staf.
- **Langkah:** 1) `/admin/login` → **Masuk ke Servana Studio** dengan email dan password; 2) pemilik
  baru memakai **Daftar** di `/admin/signup` (**Langkah 1 dari 4**); 3) staf yang diundang membuka
  tautan di email, halaman **Undangan staf** menampilkan perannya, lalu masuk; 4) lupa sandi: buka
  tautan atur ulang, halaman **Ganti password**.
- **URL:** `/admin/login`, `/admin/signup`, `/admin/invite/<token>`, `/admin/reset/<token>`
- **Keadaan awal:** akun sudah dibuat, atau undangan masih berlaku.
- **Kesalahan umum:** membuka tautan undangan dengan akun lain yang sudah masuk. Halaman menawarkan
  **Keluar dan ganti akun**; undangan hanya untuk email yang diisi pengundang.

## Bukti

Langkah di atas dibaca dari `main` pada 3 Nov 2026: label tamu di `src/lib/ordering/copy.ts:43-658`
dan `src/lib/ordering/reservation-copy.ts:8-80`; pilihan bahasa di `copy.ts:44`; pengaturan toko yang
membuka halaman sambutan, E-menu, dan struk WhatsApp di `src/server/settings/fields.ts:128-332`; menu
Counter di `src/components/counter/CounterApp.tsx:23-27`, gerbang pasang, masuk, dan buka shift di
`src/components/counter/Gates.tsx:62-217`; label Jual di `src/components/counter/PosScreen.tsx:250-609`;
pembayaran di `src/components/counter/PaySheet.tsx:443-742`; meja di
`src/components/counter/TablesScreen.tsx:28-186`; shift di `src/components/counter/ShiftScreen.tsx:35-378`;
menu kiri Studio di `src/lib/studio/nav.ts:67-145`; peran bawaan dan izinnya di
`src/server/staff/roles.ts:8-56`; pengalihan `/qr` dan `/setup` di
`src/app/admin/(app)/m/[merchant]/qr/page.tsx:10-17` dan `.../setup/page.tsx:6-9`; halaman tautan
rusak di `src/app/order/[tenantSlug]/s/page.tsx:6-19`; struk yang tidak ditemukan di
`src/lib/receipts/not-found-page.ts:2-7`.

Langkah-langkah ini belum dijalankan QA dengan `qa-run.sh`; status uji per fitur ada di
`docs/manual/INDEX.md`. Pindah dan gabung meja (ORD-26) belum ada di layar kasir `main`.
