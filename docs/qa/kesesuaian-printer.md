# Uji kesesuaian printer (KSR-10)

Satu lembar uji dicetak di setiap printer yang kita dukung lewat jalur yang sama dengan tiket (status dulu, lalu satu job). Pegang kertasnya di samping daftar hasil yang diharapkan di bawah, lalu catat apa yang berbeda di tabel hasil. Lembar dibuat di `src/lib/printing/conformance.ts`. Keputusan dasarnya ada di ADR-110.

Bagian otomatis sudah dijalankan di CI (`tests/printer-conformance.test.ts`): lebar penggaris sama dengan jumlah kolom untuk 58 dan 80 mm, dan byte ESC/POS lembar dikunci dengan hash. Yang tidak bisa diotomatiskan adalah yang keluar di kertas. Itu dijalankan orang di printer nyata. **Belum ada hasil nyata di dokumen ini; mengisi tabel hasil adalah tugas owner atau QA di perangkat Nostro.**

## Printer yang diuji

| Printer | Sambungan | Kertas | Driver di app |
| --- | --- | --- | --- |
| Sunmi V2 (bawaan) | Bawaan Sunmi | 58 mm | `sunmi` |
| Sunmi T2 (bawaan) | Bawaan Sunmi | 80 mm [A: dari data sheet, cek di T2 nyata] | `sunmi` |
| Epson TM (mis. TM-T82, TM-m30) | LAN | 80 mm | `epson` |
| ESC/POS generik (Xprinter, Rongta) | LAN, Bluetooth atau USB | 58 atau 80 mm | `escpos` |

## Cara menjalankan

1. Pasang perangkat dan buka **Pengaturan → Printer di perangkat ini** (atau halaman **Atur cetak perangkat ini** tepat setelah memasang).
2. Tambah printer yang diuji: pilih sambungan, alamat (dari daftar yang ditemukan), lebar kertas yang benar.
3. Tekan **Cetak uji** di baris printernya. Tidak ada job yang dibuat di server, jadi tidak ada tiket yang tertahan.
4. Bandingkan kertas dengan bagian "Hasil yang diharapkan". Catat setiap selisih di tabel hasil, dengan model printer, versi firmware bila terbaca, dan fotonya.
5. Ulangi tiga kegagalan di bawah pada printer yang sama.

## Hasil yang diharapkan di kertas

| Bagian | Yang harus terlihat |
| --- | --- |
| Kepala | Judul dua kali tinggi di tengah, nama printer dan kode perangkat, baris driver / sambungan / lebar kertas, daftar station, waktu cetak |
| 1. Lebar | Penggaris font normal persis satu baris: 32 huruf di 58 mm, 48 di 80 mm. Penggaris font kecil: 42 di 58 mm, 64 di 80 mm. Tidak ada yang terpotong atau turun ke baris kedua |
| 2. Gaya | Normal, tebal, tinggi dua kali, besar, kecil; kiri, tengah, kanan sesuai namanya |
| 3. Huruf dan simbol | Aksen tertulis tanpa tanda (café jadi cafe), tanda pisah dan kutip melengkung jadi tanda biasa, × jadi x, • jadi *. Tidak ada kotak atau tanda tanya |
| 4. Garis | Satu garis putus-putus dan satu garis penuh, selebar kertas |
| 5. Kode QR | Terbaca kamera ponsel dan membuka `servana.id/uji-printer`. Modul tidak buram atau melar |
| 6. Gambar | Papan catur 8 titik per kotak, kotak kiri atas hitam. Tidak terbalik, tidak tertarik, tidak bergaris |
| 7. Potong | Tiga baris kosong, lalu kertas terpotong di bawah baris keterangan. Printer tanpa pemotong boleh tidak memotong, catat saja |

Angka kolom di atas diambil dari `columnsFor` dan `smallColumnsFor` di `src/lib/printing/layout.ts`; bila berubah, perbarui tabel ini bersama tes.

## Tiga kegagalan yang dicoba

| Cara | Yang harus terjadi |
| --- | --- |
| Buka penutup atau habiskan kertas lalu tekan **Cetak uji** | Cetak uji berhenti dengan pesan kertas habis atau penutup terbuka; tidak ada yang keluar |
| Matikan printer (atau cabut LAN) lalu tekan **Cetak uji** | Pesan printer tidak tersambung; tidak ada yang keluar |
| Alamat LAN salah (mis. `192.168.1.300`) | Formulir menolak simpan dengan contoh alamat yang benar |

Pemetaan status tiap SDK ke kode kesalahan ada di `docs/COUNTER_PRINTING.md`; tes memeriksa bahwa semua kodenya dikenal `errors.ts`.

## Tabel hasil

Isi satu baris per printer per putaran uji. Ganti «Belum» dengan «Lulus», atau tulis selisihnya.

| Tanggal | Printer | Kertas | Lebar | Gaya | Huruf | Garis | QR | Gambar | Potong | Kegagalan | Catatan | Penguji |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| - | Sunmi V2 | 58 | Belum | Belum | Belum | Belum | Belum | Belum | Belum | Belum | | |
| - | Sunmi T2 | 80 | Belum | Belum | Belum | Belum | Belum | Belum | Belum | Belum | | |
| - | Epson (LAN) | 80 | Belum | Belum | Belum | Belum | Belum | Belum | Belum | Belum | | |
| - | ESC/POS generik | 58 | Belum | Belum | Belum | Belum | Belum | Belum | Belum | Belum | | |

## Bila lembar atau pengkode berubah

Hash di `tests/printer-conformance.test.ts` sengaja gagal. Cetak lembar yang baru di keempat printer, isi tabel hasil, baru perbarui hash.
