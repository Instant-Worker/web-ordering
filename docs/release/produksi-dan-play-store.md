# Daftar periksa rilis: produksi dan Play Store (Servana Counter)

Status per 6 Nov 2026, dari kode di main. **Ada** = terbukti di repo. **Perlu** = pekerjaan atau keputusan yang belum ada. **Owner** = hanya owner yang bisa. Dasar aturan Play: kebijakan Google Play yang berlaku saat ini; cek ulang di Play Console sebelum kirim.

## A. Halaman legal (web, dikerjakan di SITE-03, #956)

| Butir | Status |
| --- | --- |
| URL kebijakan privasi (`/kebijakan-privasi`, `/en/privacy`) | Ada, draf |
| Syarat dan ketentuan (`/syarat-ketentuan`, `/en/terms`) | Ada, draf |
| URL hapus akun dan data (`/hapus-akun`, `/en/delete-account`), diminta Play untuk app dengan akun | Ada, draf: jalur permintaan lewat WhatsApp, bukan swalayan |
| Tautan di footer, sitemap, robots | Ada |
| Nama badan hukum, alamat, email kontak (PT Sakina Sejahtera Sentosa, dari NIB dan NPWP, 6 November 2026) | Sudah dipasang di Kebijakan privasi dan Syarat |
| Tinjauan penasihat hukum, janji 30 hari | Owner |
| Penghapusan data pelanggan lengkap (CRM2-10, #748, #754: nomor mentah di pesanan) | Perlu keputusan owner; halaman hanya menjanjikan yang terjadi sekarang |
| Hapus akun dari dalam aplikasi atau Studio (swalayan) | Perlu, bila Play menolak jalur web saja |

## B. Servana Counter di Play Console

| Butir | Status |
| --- | --- |
| `applicationId` `id.servana.counter`, `targetSdk` 36, `compileSdk` 36, versi 0.1.0 | Ada |
| Build rilis: minify aktif, `SERVER_URL` wajib | Ada |
| Penandatanganan rilis (upload key + Play App Signing) dan keluaran AAB | Kode siap: `release` memakai upload key bila properti `servana.uploadStoreFile` diberikan (android/README.md). Owner membuat keystore dan menyimpannya di luar repo |
| Akun pengembang Play (jenis organisasi atau pribadi; akun pribadi baru wajib uji tertutup dengan penguji selama beberapa hari sebelum produksi) | Owner |
| Formulir Data safety: data dikumpulkan = nomor ponsel, nama, email, pesanan, catatan kesalahan, ID perangkat/analitik; dikirim ke penyedia (lihat kebijakan privasi); enkripsi saat transit; jalur hapus = URL hapus akun | Perlu diisi owner dari kebijakan privasi |
| Deklarasi layanan latar depan jenis `specialUse` (`FOREGROUND_SERVICE_SPECIAL_USE`) dengan penjelasan: menjaga koneksi pesanan masuk | Perlu |
| Izin `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` termasuk izin sensitif; Play meminta alasan inti fungsi (pesanan harus berbunyi saat layar mati). Risiko ditolak. | Perlu keputusan: pertahankan dengan alasan, atau ganti petunjuk manual |
| Izin lokasi hanya Android 11 ke bawah untuk Bluetooth (`maxSdkVersion` 30) | Ada |
| Penilaian konten (kuesioner), kategori (Bisnis), alamat email kontak pengembang | Owner |
| Listing: judul, deskripsi singkat (80 huruf) dan lengkap (4.000), ikon 512x512, grafik fitur 1024x500, minimal dua tangkapan layar ponsel, tablet 7 dan 10 inci karena Counter dipakai di tablet | Perlu; tangkapan layar tanpa data merchant asli (bukan Nostro) |
| Akun uji untuk peninjau Play (login Studio pakai OTP WhatsApp: beri akun demo yang tidak butuh OTP atau instruksi jelas) | Perlu |
| Kebijakan iklan: aplikasi tanpa iklan | Ada |

## C. Produksi web

| Butir | Status |
| --- | --- |
| Domain dan nama merek final (servana.id tidak bisa dipakai, nama baru belum dipilih, situs sekarang di servana.jamalullail.id) | Owner |
| `SITE_URL` di Coolify agar canonical dan sitemap benar | Owner |
| Basis data produksi baru (reset butuh persetujuan owner) | Owner |
| Payment gateway (Midtrans) disetujui, kunci server di Coolify; sampai itu, bayar di kasir | Owner, tertunda |
| SPF/DKIM Resend untuk domain pengirim (#808), kuota Resend | Owner |
| Sentry DSN dan PostHog key di Coolify | Ada |
| Deploy tidak lagi tertahan antrean runner CI (#168) | Hermes |
| Cadangan basis data dan pemulihan diuji | Perlu |
| Persetujuan Nostro bila tangkapan layar Servana Order dari menunya tampil di situs | Owner |

## D. Urutan yang disarankan

1. Owner meninjau dan menyetujui halaman legal (A), mengisi nama badan hukum dan kontak.
2. Engineering menambah penandatanganan rilis dan AAB (B).
3. Owner mengisi Data safety dan listing dari kebijakan privasi dan berkas ini.
4. Uji tertutup di Play (bila akun pribadi), lalu produksi.
