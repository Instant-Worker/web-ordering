# Landing page yang menghasilkan leads

Riset untuk situs publik Servana (27 September 2026). Tujuannya satu: pemilik restoran yang datang ke situs **mulai ngobrol dengan tim Servana lewat WhatsApp**, atau mengisi formulir singkat yang juga berakhir di WhatsApp.

Angka di bawah berasal dari blog vendor dan agensi pemasaran, bukan riset akademik. Pakai sebagai arah, lalu ukur sendiri di situs kita (lihat bagian Mengukur).

## Yang dikatakan riset

1. **Layar pertama menentukan.** Nielsen Norman Group menemukan pengunjung menghabiskan sekitar 57% waktunya di bagian atas halaman, dan banyak yang pergi kalau tidak menemukan yang relevan dalam 10 detik pertama ([Genesys Growth](https://genesysgrowth.com/blog/designing-b2b-saas-landing-pages), [Flow Agency](https://www.flow-agency.com/blog/b2b-saas-landing-page-best-practices/)). Di layar pertama harus ada: hasil yang didapat restoran, gambar produk asli, dan satu tombol utama.
2. **Satu aksi utama, jelas.** Tombol utama menyebut tindakannya ("Chat di WhatsApp"), tombol kedua lebih pelan ([Genesys Growth](https://genesysgrowth.com/blog/designing-b2b-saas-landing-pages)). Tombol yang sama diulang setelah setiap bagian besar, supaya pengunjung yang sudah yakin tidak perlu menggulir balik.
3. **Formulir pendek.** Analisis HubSpot atas 40.000+ landing page: makin banyak kolom, makin rendah konversi. Contoh angka yang sering dikutip: 3 kolom sekitar 10%, 7 kolom sekitar 5% ([Venture Harbour](https://ventureharbour.com/how-form-length-impacts-conversion-rates/), [HubSpot](https://blog.hubspot.com/blog/tabid/6307/bid/6746/which-types-of-form-fields-lower-landing-page-conversions.aspx)). CXL mencatat pengecualian: yang penting adalah kolom yang terasa sulit atau sensitif, bukan jumlahnya saja ([CXL](https://cxl.com/blog/reduce-form-fields/)). Untuk demo, minta yang perlu untuk mulai ngobrol, sisanya ditanya di chat.
4. **WhatsApp cocok untuk Indonesia.** Indonesia termasuk pengunduh WhatsApp dan WhatsApp Business terbesar di dunia ([Electro IQ](https://electroiq.com/stats/whatsapp-business-statistics/)). Meta sendiri menyarankan tombol click-to-chat sebagai jalur leads untuk usaha kecil ([WhatsApp Business](https://whatsappbusiness.com/resources/resource-library/lead-generation-strategies-smb-whatsapp/)). Pemilik restoran lebih cepat membalas chat daripada email.
5. **Bukti sosial paling berpengaruh**, dan yang spesifik lebih kuat dari yang umum: nama restoran dengan satu hasil nyata lebih dipercaya daripada "ratusan restoran" ([Genesys Growth](https://genesysgrowth.com/blog/designing-b2b-saas-landing-pages)). Kita belum punya ini, jadi situs tidak memakai angka atau testimoni karangan (docs/CONTENT_STANDARDS.md). Ini celah terbesar yang perlu diisi.

## Struktur yang dipakai

Urutannya mengikuti pertanyaan di kepala pemilik restoran.

| Bagian | Pertanyaan pengunjung | Isi di Servana |
| --- | --- | --- |
| Hero | "Ini untuk saya? Apa hasilnya?" | "Lebih banyak pesanan dari setiap meja", foto produk, tombol Chat di WhatsApp |
| Masalah → hasil | "Mereka paham masalah saya?" | Empat kebocoran penjualan dan cara Servana menutupnya |
| Perjalanan tamu | "Bagaimana cara kerjanya?" | Lima tahap dari scan QR sampai tamu kembali |
| Produk | "Apa saja isinya?" | Order, Kiosk, Counter, Studio, CRM |
| Cocok untuk Indonesia | "Apakah aman dan cocok?" | Brand sendiri, dana ke akun sendiri, rupiah, dua bahasa, POS tetap |
| Cara mulai | "Kalau saya tertarik, lalu apa?" | Tiga langkah: chat, demo, menu tayang |
| Tanya jawab | "Bagaimana dengan …?" | Keberatan umum: aplikasi, bayar, ESB, printer, harga |
| Ngobrol | "Oke, saya mau." | Tombol WhatsApp dan formulir dua kolom wajib |

Tombol WhatsApp juga melayang di pojok layar di setiap halaman.

## Cara menulis

- Judul menyebut hasil untuk restoran, bukan fitur ("Lebih banyak pesanan", bukan "Sistem QR modern").
- Setiap fitur dijelaskan sebagai uang yang tidak hilang: tamu tidak menunggu, pesanan bertambah, tamu kembali.
- Kalimat pendek, kata kerja langsung, bahasa pemilik warung, bukan bahasa agensi.
- Jangan pakai angka, logo, atau testimoni tanpa sumber. Satu kutipan asli lebih kuat dari sepuluh klaim umum.
- Kurangi risiko untuk bertanya: "Ngobrol dulu, tidak perlu isi formulir."
- Pesan WhatsApp sudah terisi, jadi pengunjung cukup menekan kirim.

## Yang masih perlu dari tim Servana

1. **Bukti dari pilot.** Setelah Nostro Cafe memakai Servana: izin menyebut namanya, satu kutipan pemilik atau manajer, dan satu angka nyata (misalnya pesanan lewat QR per hari, atau rata-rata nilai pesanan sebelum dan sesudah).
2. **Harga atau titik awal harga.** Pengunjung B2B sering pergi kalau harga sama sekali tidak disebut. Bahkan "mulai dari Rp… per toko per bulan" membantu.
3. **Video singkat** 30 sampai 60 detik: tamu scan QR, tiket keluar di dapur.
4. **Janji waktu balas** yang benar-benar bisa dipegang tim (misalnya "dibalas di jam kerja").

## Mengukur

Situs mengirim event ke PostHog (docs/TELEMETRY.md): `site.whatsapp_clicked` dengan posisi tombolnya, dan `site.demo_form_sent`. Dengan `$pageview` kita bisa melihat:

- berapa persen pengunjung menekan tombol WhatsApp, dan tombol mana yang paling sering dipakai;
- apakah formulir dipakai atau pengunjung lebih suka langsung chat;
- halaman produk mana yang paling sering berujung chat.

Uji satu perubahan dalam satu waktu (judul, teks tombol, atau urutan bagian), lalu bandingkan persentase klik WhatsApp.
