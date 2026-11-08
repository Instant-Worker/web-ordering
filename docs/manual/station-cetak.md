# Station cetak

Station adalah tempat tiket dicetak di satu cabang, misalnya Kasir, Dapur panas, atau Bar. Anda menugaskan kategori atau item ke station; perangkat Servana Kasir lalu dipasang ke station di aplikasi dan mencetak item station itu.

Untuk: manajer toko dan owner. Melihat halaman butuh izin lihat cabang; mengubah butuh izin mengelola perangkat.

## Membuka halaman

Studio > **Cabang** > pilih cabang > tab **Station cetak**.

## Membuat station

1. Di bagian **Station**, isi **Nama station** di bawah daftar. Namai menurut fungsinya (Dapur panas, Dapur dingin, Bar, Pengambilan), bukan «Printer 2». Nama paling panjang 40 karakter dan tidak boleh sama dengan station lain di cabang itu.
2. Ketuk **Tambah station**.

Station **Kasir** sudah ada dan tidak bisa dihapus: struk pelanggan dan tiket item tanpa station tercetak di sana.

Untuk mengganti nama, ubah isi kolom di bawah penugasan station itu lalu ketuk **Ganti nama**.

## Menugaskan kategori dan item

1. Di kartu station, centang **Kategori** yang dicetak di station itu.
2. Bila satu item perlu ke station lain, buka **Pengecualian per item** dan centang item itu. Item yang dicentang tercetak di station tersebut, apa pun station kategorinya. Satu item boleh dicentang di lebih dari satu station.
3. Ketuk **Simpan penugasan**.

Perubahan berlaku untuk pesanan berikutnya. Pesanan yang sudah dibuat dan cetak ulang tetap memakai station saat dibuat. Item baru di sebuah kategori mengikuti station kategorinya.

## Cabang yang belum menugaskan apa pun

Selama belum ada kategori atau item yang ditugaskan, tidak ada item «tanpa station». Seluruh pesanan tercetak sebagai satu tiket biasa di station Kasir. Tanda «Tanpa station», tiket terpisah, dan daftar di Studio mulai berlaku setelah penugasan pertama.

## Item tanpa station

Setelah ada penugasan, item yang belum masuk station mana pun tampil di bagian **Item tanpa station**. Item itu tidak hilang: tercetak di tiket terpisah berjudul «TANPA STATION» di station Kasir, dan pesanan tidak tertahan. Tugaskan kategorinya supaya tercetak di tempat yang benar.

## Pratinjau routing

Di bagian **Pratinjau routing**, pilih satu menu lalu ketuk **Lihat tujuan cetak**. Layar menyebut station dan perangkat tujuannya. Bila sebuah station belum dipegang perangkat mana pun, ada peringatan: tiketnya menunggu sampai ada perangkat yang memegangnya.

## Menonaktifkan station

Ketuk **Nonaktifkan** di kartu station dan setujui konfirmasinya. Penugasan station dan perangkat yang memegangnya dilepas, dan item-nya jatuh ke tiket «TANPA STATION» bila cabang masih punya penugasan lain. Station yang pernah mencetak hanya dinonaktifkan, bukan dihapus, supaya riwayat cetaknya tetap ada.

## Perangkat terhubung

Bagian **Perangkat terhubung** menampilkan tiap perangkat, apakah ia terhubung, station yang dipegangnya, dan status printernya (Siap, Tidak terhubung, Kertas habis, Error). Perangkat melapor tiap 30 detik; yang diam lebih dari 90 detik tampil **Tidak terhubung**. Angka 90 detik adalah usulan awal yang belum diuji dengan layar perangkat mati.

Memasang station ke perangkat dilakukan di aplikasi Servana Kasir, bukan di Studio.

## Bila tiket tidak keluar

1. Periksa kertas dan kabel printer.
2. Lihat status printer di **Perangkat terhubung**.
3. Pastikan station-nya dipegang perangkat (kartu station tidak bertanda **Belum ada perangkat**).
4. Cek tujuan menu di **Pratinjau routing**.
5. Tekan Cetak uji di aplikasi Servana Kasir.
