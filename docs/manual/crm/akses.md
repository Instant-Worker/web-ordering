# Cara membuka tiap fitur pelanggan (CRM)

Id di bawah sama dengan urutan baris domain crm di `docs/manual/INDEX.md`. `<merchant>` adalah nama
toko di alamat, mis. `warung-bu-ani`. Semua langkah dimulai dari halaman masuk Studio.

## Titik awal yang sama untuk semua fitur staf

1. Buka `/admin/login`, masuk dengan email dan sandi staf.
2. Di menu kiri, grup **Hari ini**, klik **Pelanggan**.
3. Halaman Pelanggan punya lima tab: **Ringkasan** (tab awal), **Daftar pelanggan**,
   **Poin & hadiah** (atau **Stempel & hadiah** bila tokonya memakai kartu stempel), **Kirim pesan**,
   **Penilaian tamu**.
4. Halaman di bawah sebuah tab dibuka dari tab itu sendiri, bukan dari menu kiri: Kelompok pelanggan
   dan Kirim promo dari **Kirim pesan**; Laporan pelanggan dan Riwayat poin dari **Daftar pelanggan**;
   Voucher dan Kartu gosok dari **Poin & hadiah**.

Alamat dasar CRM: `/admin/m/<merchant>/crm`.

## Siapa yang boleh, dan apa yang tidak mereka lihat

- **Owner**: semua halaman CRM, termasuk mengunduh daftar pelanggan dan mengubah aturan program.
- **Manajer toko** (peran bawaan): hanya melihat. Nomor HP dan email disamarkan menjadi
  `0812****5678`, tombol simpan dan kirim tidak muncul, dan daftar pelanggan tidak bisa diunduh.
  Alasannya: nomor lengkap hanya untuk staf yang boleh mengubah pelanggan atau mengirimi mereka pesan.
- **Staf CRM** dengan izin ubah: mengubah program, voucher, kelompok, kartu gosok, dan pengaturan
  penilaian. Menambah atau mengurangi poin butuh izin tersendiri, yang juga bisa dipegang staf lain.
- **Pengirim promo**: membuka layar Kirim promo dan mengirimnya; nomor HP terlihat penuh.
- **Kasir** dan **Dapur**: tidak melihat menu Pelanggan sama sekali.
- **Staf yang dibatasi ke sebagian cabang**: semua layar CRM hanya bisa dilihat, dan angkanya hanya
  pelanggan cabang itu. Pesan dan aturan berlaku untuk semua cabang, jadi tidak bisa diubah dari akun
  seperti ini.
- Tanpa izin lihat CRM, alamat CRM menjawab **halaman tidak ditemukan**, bukan "Anda tidak boleh".

## CRM-01 Ringkasan pelanggan

- **Peran:** staf yang boleh melihat CRM.
- **Langkah:** 1) masuk; 2) menu kiri **Hari ini → Pelanggan**; 3) tab **Ringkasan** langsung terbuka.
- **URL:** `/admin/m/<merchant>/crm`
- **Keadaan awal:** sudah ada tamu yang mengisi nomor HP atau email. Baris program dibuat otomatis
  saat halaman ini pertama dibuka, jadi status "belum dimulai" hanya berarti aturannya belum disimpan.
- **Kesalahan umum:** mengira angkanya rusak karena nol. Hitungan muncul setelah tamu pertama mengisi
  nomor HP atau email; akun yang dibatasi cabang hanya menghitung pelanggan cabang itu, dan itu
  tertulis di bawah judul.

## CRM-02 Pelanggan: daftar dan cari

- **Peran:** staf yang boleh melihat CRM. Unduh daftar hanya Owner.
- **Langkah:** 1) Pelanggan; 2) tab **Daftar pelanggan**; 3) isi **Cari** dengan nama, nomor HP, atau
  email lalu klik **Terapkan** — pilihan Level dan Urutkan ikut terkirim di tombol yang sama;
  4) pakai chip saringan di bawah kotak cari; 5) klik satu baris untuk membuka detailnya di samping.
- **URL:** `/admin/m/<merchant>/crm/customers`
- **Keadaan awal:** tamu terdaftar otomatis saat mengisi nomor HP atau email di menu QR, kiosk, atau
  kasir.
- **Kesalahan umum:** mencari nomor HP lengkap dengan akun baca-saja — nomornya memang disamarkan di
  layar; dan mengira tamu tanpa nomor HP atau email ikut terdaftar (tidak).

## CRM-03 Kartu pelanggan: riwayat, level, poin

- **Peran:** staf yang boleh melihat CRM. Menyesuaikan poin butuh izin ubah poin.
- **Langkah:** 1) Pelanggan; 2) **Daftar pelanggan**; 3) klik nama pelanggan; 4) bagian **Ringkasan
  orang ini**, **Pesanan**, nama program (Poin/Stempel), **Voucher**, **Pesan**, **Lainnya**.
- **URL:** `/admin/m/<merchant>/crm/customers/<id pelanggan>`
- **Keadaan awal:** pelanggan pernah memesan dengan nomor HP atau email.
- **Kesalahan umum:** membuka tautan lama setelah dua kartu pelanggan digabung — kartu yang sudah
  digabung menjawab tidak ditemukan. Cari nomor atau email barunya dari daftar.

## CRM-04 Poin terkumpul otomatis dari pesanan

- **Peran:** tamu; tidak ada halaman yang perlu dibuka tamu.
- **Langkah:** 1) tamu memesan lewat menu QR atau kasir dan mengisi nomor HP; 2) pesanan dibayar dan
  selesai; 3) poin masuk sendiri; 4) staf melihatnya di kartu pelanggan (CRM-03).
- **URL:** tidak ada halaman tamu; hasilnya di `/admin/m/<merchant>/crm/customers/<id pelanggan>`
- **Keadaan awal:** aturan program sudah disimpan dan program aktif.
- **Kesalahan umum:** menunggu poin dari pesanan yang belum dibayar atau dibatalkan, atau sebelum
  aturan program disimpan — poin hanya dihitung dari pesanan selesai setelah program aktif.

## CRM-05 Kelompok pelanggan (segmen)

- **Peran:** staf yang boleh melihat CRM; mengubah butuh izin ubah, dan akun yang dibatasi cabang hanya
  bisa melihat.
- **Langkah:** 1) Pelanggan; 2) tab **Kirim pesan**; 3) tautan **Kelompok pelanggan**; 4) klik
  **+ Kelompok sendiri** untuk menulis aturan, atau **Pakai** pada salah satu contoh; 5) simpan.
- **URL:** `/admin/m/<merchant>/crm/segments`
- **Keadaan awal:** sudah ada pelanggan dengan riwayat pesanan; satu kelompok butuh minimal satu aturan.
- **Kesalahan umum:** mengira angka anggota berubah sendiri setiap hari — isinya dihitung ulang saat
  kelompok disimpan dan setiap kali promo dikirim, dan tanggal hitung terakhir tertulis di barisnya.

## CRM-06 Kirim pesan

- **Peran:** melihat riwayat cukup izin lihat; mengirim butuh izin kampanye, dan akun harus mengelola
  semua cabang.
- **Langkah:** 1) Pelanggan; 2) tab **Kirim pesan**; 3) baca daftar promo yang sudah dikirim beserta
  hasilnya; 4) klik **Kirim promo** untuk promo baru; 5) bagian **Pesan otomatis** untuk pesan yang
  terkirim sendiri saat suatu kejadian, mis. ucapan ulang tahun.
- **URL:** `/admin/m/<merchant>/crm/messages`
- **Keadaan awal:** kanal pesan sudah tersambung — statusnya terlihat di Ringkasan.
- **Kesalahan umum:** mencari kotak untuk menulis pesan sekali kirim di halaman ini. Di sini hanya
  riwayat dan pesan otomatis; pesan promo ditulis di layar **Kirim promo**.

## CRM-07 Kirim promo WhatsApp

- **Peran:** izin kampanye, dan akun harus mengelola semua cabang.
- **Langkah:** 1) dari Ringkasan atau **Kirim pesan**, klik **Kirim promo**; 2) **Kirim lewat**:
  WhatsApp atau email; 3) **Kepada siapa**: pilih satu kelompok — angka di chip adalah jumlah yang
  benar-benar akan dikirimi; 4) **Hadiah**: tanpa voucher, atau voucher pribadi dengan minimal belanja
  dan masa berlaku; 5) **Isi pesan**: pilih gaya, lalu periksa contohnya; 6) bila perlu, centang **Ukur
  hasilnya** dan isi **Jadwalkan** (kosongkan untuk kirim sekarang); 7) klik tombol kirim — labelnya
  menyebut jumlah penerima.
- **URL:** `/admin/m/<merchant>/crm/messages/promo`
- **Keadaan awal:** WhatsApp (atau email) tersambung, dan pelanggan sudah menyatakan setuju menerima
  promo — persetujuan tercatat di kartu pelanggan, bagian **Pesan**.
- **Kesalahan umum:** angka penerima nol lalu dianggap rusak. Hanya pelanggan yang setuju dikirimi;
  untuk email, hanya alamat yang sudah dikonfirmasi pelanggan. Promo yang jatuh di luar jam kirim
  berstatus **Menunggu jam kirim**, bukan gagal — tidak perlu dikirim ulang.

## CRM-08 Program poin dan aturan program

- **Peran:** izin ubah. Akun yang dibatasi cabang hanya bisa melihat.
- **Langkah:** 1) Pelanggan; 2) tab **Poin & hadiah** (atau **Stempel & hadiah**); 3) bagian **Aturan
  program**: jenis program, nilai belanja per poin atau per stempel, level; 4) simpan.
- **URL:** `/admin/m/<merchant>/crm/program`
- **Keadaan awal:** tidak ada; baris program dibuat otomatis saat tab CRM pertama dibuka.
- **Kesalahan umum:** mengubah aturan lalu menutup halaman tanpa menyimpan. Lencana di kanan atas
  tetap **belum dimulai**, dan tamu tidak mendapat poin sampai aturan disimpan.

## CRM-09 Voucher

- **Peran:** izin ubah. Akun yang dibatasi cabang hanya melihat voucher cabangnya.
- **Langkah:** 1) Pelanggan; 2) tab **Poin & hadiah**; 3) **Voucher**; 4) **+ Voucher baru**: nama,
  nilai potongan, kode bersama bila dipakai banyak orang, cabang, cara pesan, kuota; 5) simpan.
- **URL:** `/admin/m/<merchant>/crm/vouchers`
- **Keadaan awal:** program aktif bila voucher ditukar dengan poin.
- **Kesalahan umum:** membuat voucher pribadi lalu menunggu tamu memakainya. Voucher pribadi baru
  sampai ke tamu lewat **Kirim promo**, pesan otomatis, atau penukaran poin.

## CRM-10 Kartu gosok dan hadiah

- **Peran:** izin ubah. Akun yang dibatasi cabang hanya bisa melihat.
- **Langkah:** 1) Pelanggan; 2) tab **Poin & hadiah**; 3) **Kartu gosok & hadiah**; 4) **+ Kartu
  baru**: nama, syarat belanja, hadiah (poin, voucher, atau menu), kuota, peluang menang; 5) simpan.
- **URL:** `/admin/m/<merchant>/crm/win-campaigns`
- **Keadaan awal:** ada pesanan dari HP tamu (web atau QR meja) yang dibayar.
- **Kesalahan umum:** mengira semua pesanan ikut diundi. Undian hanya untuk pesanan sampai 24 jam
  setelah dibuat, sekali per pesanan, berhenti saat kuota hadiah habis.

## CRM-11 Penilaian tamu dan pengaturannya

- **Peran:** izin lihat untuk membaca dan mengunduh CSV; izin ubah untuk pengaturan.
- **Langkah:** 1) Pelanggan; 2) tab **Penilaian tamu**; 3) saring cabang dan tanggal; 4) **Pengaturan
  penilaian**: centang **Tampilkan form penilaian** dan isi **Link ulasan Google Maps**; 5) **Simpan
  pengaturan**.
- **URL:** `/admin/m/<merchant>/crm/feedback`
- **Keadaan awal:** tamu menyelesaikan pesanan web atau QR; satu penilaian per pesanan.
- **Kesalahan umum:** mengira pengaturan hanya berlaku untuk cabang sendiri. Pengaturan ini berlaku
  semua cabang, jadi akun yang dibatasi cabang hanya bisa melihatnya.

## CRM-12 Laporan pelanggan

- **Peran:** izin lihat. Unduh hanya Owner.
- **Langkah:** 1) Pelanggan; 2) tab **Daftar pelanggan**; 3) tautan **Laporan pelanggan**; 4) atur
  periode, cari nama/nomor/email, batas poin dan batas belanja; 5) **Terapkan**; 6) unduh bila Owner.
- **URL:** `/admin/m/<merchant>/crm/reports`
- **Keadaan awal:** sudah ada pesanan selesai dalam periode yang dipilih.
- **Kesalahan umum:** mengira unduhan terpotong karena rusak. Berkasnya memang berisi 50.000 pelanggan
  pertama saja; persempit pencarian atau saringan untuk sisanya.

## CRM-13 Riwayat poin dan transaksi

- **Peran:** izin lihat.
- **Langkah:** 1) Pelanggan; 2) tab **Daftar pelanggan**; 3) tautan **Riwayat poin** (Riwayat stempel
  pada kartu stempel); 4) cari pelanggan atau atur tanggal; 5) **Terapkan**.
- **URL:** `/admin/m/<merchant>/crm/reports/points`
- **Keadaan awal:** program aktif dan sudah ada pesanan selesai.
- **Kesalahan umum:** menjumlahkan kolom transaksi lalu membandingkannya dengan saldo pelanggan.
  Poin kedaluwarsa dan penyesuaian manual ikut tercatat sebagai transaksi; saldo yang berlaku ada di
  kartu pelanggan.

## CRM-14 Rekomendasi untuk staf CRM

- **Peran:** izin lihat CRM.
- **Langkah:** 1) menu kiri, grup **Menu**; 2) **Saran tambahan**. Alamat CRM lama langsung
  mengalihkan ke halaman ini, jadi penanda lama tetap bekerja.
- **URL:** `/admin/m/<merchant>/saran-tambahan` (alamat lama `/admin/m/<merchant>/crm/recommendations`
  mengalihkan ke sini)
- **Keadaan awal:** menu toko sudah berisi hidangan.
- **Kesalahan umum:** mencari "Rekomendasi" di dalam tab CRM. Halamannya pindah ke grup Menu dan
  namanya sekarang **Saran tambahan**, bersama aturan tawaran ke tamu.

## CRM-15 Berhenti berlangganan email

- **Peran:** pelanggan; tidak perlu masuk.
- **Langkah:** 1) buka email promo dari toko; 2) klik tautan berhenti di kaki email; 3) halaman
  **Berhenti terima email promo dari <toko>** terbuka; 4) klik **Berhenti terima email promo**;
  5) bila berubah pikiran, klik **Batalkan, tetap terima promo**.
- **URL:** `/admin/email/berhenti/<token>`
- **Keadaan awal:** pelanggan pernah setuju menerima email promo dan menerima setidaknya satu email.
- **Kesalahan umum:** mengira tombol ini juga menghentikan WhatsApp — yang berhenti hanya email. Tautan
  dari email lama menjawab **Tautan tidak berlaku**; pakai tautan dari email terbaru.

## CRM-16 Persetujuan ringkasan harian lewat tautan

- **Peran:** Owner, sebagai penerima nomor.
- **Langkah:** 1) buka pesan WhatsApp dari Servana yang berisi tautan persetujuan; 2) halaman **Terima
  ringkasan dari <toko>?** terbuka; 3) klik **Setuju** atau **Tolak**; 4) jawaban menggantikan kedua
  tombol, dan ringkasan mulai dikirim ke nomor itu bila setuju.
- **URL:** `/admin/ringkasan-harian/setuju/<token>`
- **Keadaan awal:** nomor sudah didaftarkan di halaman **Ringkasan WA** dan permintaan konfirmasi sudah
  dikirim.
- **Kesalahan umum:** membuka tautan yang sama dua kali, atau setelah 7 hari — halaman menjawab **Link
  tidak berlaku** karena tautannya sekali pakai. Minta kirim ulang konfirmasi dari Studio.

## Bukti

Langkah di atas dibaca dari halaman di `main` pada 1 Nov 2026: `src/lib/studio/nav.ts:87`,
`src/lib/studio/crm-tabs.ts:27`, izin di `db/migrations/0020_crm.sql:576-579` dan
`src/server/staff/roles.ts:8-56`, penyamaran kontak di
`src/app/admin/(app)/m/[merchant]/crm/_lib/contact.ts:11`, serta tiap `page.tsx` di
`src/app/admin/(app)/m/[merchant]/crm/`. Langkah-langkah ini belum dijalankan QA dengan
`qa-run.sh`; status uji per fitur ada di `docs/manual/INDEX.md`.
