# Uji PR #1145–#1181 di produksi — 9 Nov 2026

Dijalankan Hermes pada **9 November 2026, 07.52–08.45 WIB** terhadap
`https://servana.jamalullail.id`, image `127.0.0.1:5000/web-ordering:latest` yang
dideploy dari `14c6b775` (merge PR #1182), kontainer
`ke4wbvhinag...234500` → `healthy`.

Merchant uji: **Kedai QA Satu** (cabang UTAMA, kode `QAS`). Grup QA Dua tidak diuji
karena seluruh kasus menyebut cabang UTAMA. Nostro tidak disentuh. Tidak ada promo
WhatsApp dan tidak ada pembayaran nyata. Nomor WhatsApp uji: `+628••••2821`;
pengirim Servana `+62 878-9774-7283`.

**Hasil: 26 PASS, 3 temuan, 0 gagal.** Rincian di `hasil.md`; tangkapan layar di
`lampiran/`.

## Cara uji

| Jalur | Alat |
|---|---|
| WhatsApp | Pesan tamu dimasukkan ke antrean `wa_order_messages` untuk percakapan uji, lalu `/api/internal/crm/tick` dijalankan; hasilnya dibaca dari `/api/sessions/<id>/messages` di gateway OpenWA (bukan dari tabel Servana), jadi yang diverifikasi adalah pesan yang benar-benar keluar ke WhatsApp. |
| Studio, menu tamu | Chromium sungguhan, klik nyata pada tombol; perubahan dipastikan ulang lewat SQL dan muat ulang halaman. |
| Database | `psql` ke `djx0944sp6n6iwwqby0j5obz`, hanya baca kecuali dua keadaan yang harus dibuat (metode bayar dimatikan, harga diubah). |

## Temuan

### 1. Kategori yang sama bisa ditugaskan ke dua station tanpa peringatan (T-ST-02)

Kategori **Makanan** ditugaskan ke station baru *Hermes QA*, lalu ternyata juga bisa
ditugaskan ke *Kasir* — tersimpan, tanpa peringatan. Dua station mencetak kategori
yang sama, dan pratinjau routing tidak menyebut hal itu. Test case meminta
"peringatan" ketika satu kategori masuk dua station.

Bukti: `lampiran/T-ST-02-cat-dobel.png`; `print_station_routes` memuat dua baris
dengan `category_id` yang sama.

### 2. Buku menu lama tetap terkirim setelah harga berubah (T-BM-08)

Harga **Bom Atom** diubah 25.000 → 26.000 di Studio, buku menu **tidak** dibuat ulang,
lalu "Menu" diminta pada hari yang sama: gambar yang terkirim masih **Rp25.000**
(`lampiran/T-BM-08-harga-lama.png`). Harga di menu tamu dan di web sudah 26.000.

Ini sesuai desain (buku dibuat ulang oleh tugas harian 06.00 dan hanya bila sidik
jari berubah), tetapi laporkan sebagai temuan: tamu bisa melihat harga lama sampai
sehari penuh. Perlu keputusan owner: buat ulang seketika saat harga berubah, atau
biarkan sampai 06.00.

### 3. Checkout tanpa metode bayar tidak menjelaskan sebabnya (T-CK-01)

Semua metode bayar dimatikan. Tombol checkout menjadi **"Belum bisa dipesan"**
nonaktif, tanpa satu kata pun tentang *mengapa* — tidak `title`, tidak
`aria-describedby`, tidak teks di dekatnya (`lampiran/T-CK-01-tanpa-metode.png`).
Test case mengharapkan pesan "belum ada metode bayar"; yang muncul hanya label
tombol generik. Di sisi WhatsApp, pesan itu memang ada
(`refused_channel_unavailable` → "Cara pesan ini tidak tersedia di cabang ini"),
jadi yang kurang adalah jalur web.

Catatan tambahan saat menyiapkan keadaan ini: Studio **menolak** menyimpan toko
tanpa Tunai/EDC ketika meja memakai QR *Bayar di kasir* — pesannya jelas
("Keduai QA Satu: QR meja diatur Bayar di kasir, jadi butuh Tunai atau EDC yang
aktif..."). Keadaan "tanpa metode" karena itu dibuat langsung di `is_enabled`.

## Catatan kecil (bukan temuan)

- `jadikan 2` di web chat tidak dipahami; hanya bentuk "nama menu N" yang dikenali.
- Permintaan "Menu" kedua dalam 2 menit hanya mengirim tautan, bukan gambar —
  perilaku anti-banjir yang benar, perlu diketahui QA lain agar tidak dilaporkan
  sebagai bug.

## Keadaan yang harus dipulihkan (sudah dipulihkan)

| Yang diubah | Nilai semula | Status |
|---|---|---|
| Harga Mie Setan | 20.000 → 21.000 | **sengaja dibiarkan** (hasil T-MN-01; batalkan lewat Riwayat edit massal bila tidak diinginkan) |
| Harga Bom Atom | 25.000 → 26.000 → 25.000 | dipulihkan |
| Metode bayar (tunai, EDC kredit/debit, QRIS) | semua aktif | dipulihkan |
| Station "Hermes QA" | tidak ada | dihapus |
| Gaya buku menu | daftar bertitik (a) → kartu foto (b) | **dibiarkan** (hasil T-BM-06) |
| Font brand | Klasik → Modern | **dibiarkan** (hasil T-BR-01) |
| Kata sandi Dapur D QA | (tidak diketahui) | **dibiarkan** — diubah lewat tautan reset T-ST-05; pemilik lama harus meminta tautan baru |
| Pesanan uji | — | #A001 (WhatsApp), #A002 (web) |
| Panggilan staf Meja 1 & 2 | — | dibiarkan terbuka |

Semua keputusan di atas bisa dibalik lewat Riwayat di Studio.
