# PRD Kak Servi: asisten AI order di QR order dan WhatsApp

*Diperbarui 7 November 2026. Pemilik dokumen: PM ordering. Dokumen ini dibaca dan diperbarui oleh manusia dan agent; ikuti bagian "Cara memperbarui". Keputusan teknis: ADR-107 di `docs/DECISIONS.md`. Issue: #972.*

## 1. Ringkasan

Kak Servi adalah pelayan digital yang ramah. Chat AI order WhatsApp yang sudah ada (ADR-090) juga tampil di halaman QR order sebagai tombol mengambang kanan bawah yang membuka chat mirip WhatsApp. Di web, chat hanya untuk menambah, mengurangi, dan menentukan jumlah item; konfirmasi pesanan dan pembayaran terjadi di halaman checkout yang sudah ada. Nilai utamanya adalah tawaran tambahan yang pas (upselling dan cross-selling) sesuai kebiasaan tamu, tanpa membuat tamu merasa didesak. Nama kerja «Servana Robot» diganti Kak Servi atas persetujuan owner pada 7 Nov 2026; kata «robot» tidak tampil di layar tamu.

Merchant mengatur semuanya di satu menu Studio «Kak Servi»: saklar WhatsApp dan web, karakter, aturan tawaran, kuota dan hasil, serta tab Uji coba untuk mengetes dengan tamu uji.

## 2. Tujuan dan hasil yang diukur

**Target uji: nilai per pesanan naik 20 sampai 30 persen** (arahan owner 7 Nov 2026). Ini target uji, bukan janji ke merchant. Riset menemukan bahwa angka 15 sampai 30 persen di internet adalah klaim vendor; satu-satunya studi lapangan acak yang ditemukan (kios versus kasir) menunjukkan pesan tanpa orang yang bertanya menjual lebih sedikit. Karena itu angka hanya dikatakan bila terukur.

| Metrik | Cara ukur |
| --- | --- |
| Nilai per pesanan (utama) | Pembagian acak per sesi web atau per nomor WhatsApp: pembanding, inti, penuh; dihitung sesuai pembagian awal |
| Konversi keranjang ke pesanan | Pengaman: turun lebih dari 2 poin menghentikan uji |
| Laba kotor per pesanan | Resep dan HPP Fase 1 |
| Tawaran diterima per jenis tawaran | Log tawaran (apa, mengapa, ditampilkan, diterima, nilai tambah) |
| Keluhan, serah-terima ke staf, BERHENTI | Tabel percakapan dan CRM |

Perkiraan awal (asumsi, nilai pesanan dasar Rp50.000): delapan cara upsell ditumpuk memberi sekitar 12 persen (hati-hati), 20 persen (dasar), 29 persen (optimis). Semua angka asumsi diganti angka kelompok pembanding Nostro pada 1 sampai 2 minggu pertama setelah live.

## 3. Persona

Persona berasal dari hipotesis PM ordering, bukan data wawancara (simulasi tambahan dan pembanding di `kak-servi-riset-benchmark.md`, juga bukan wawancara). Wawancara 5 tamu dan 3 pemilik/staf tidak dijalankan (owner, 7 Nov 2026); nada dan batas tawaran dikunci dari benchmark. Panduan wawancara di `/mnt/project-files/servana-robot/persona-wawancara.md` tidak dipakai.

| Persona | Kebutuhan |
| --- | --- |
| Pemilik kafe | Tambahan penjualan tanpa merusak citra; kontrol: matikan tawaran, pilih menu yang boleh ditawarkan, lihat hasilnya |
| Kasir | Serah-terima ke staf cepat dan jelas bila robot salah |
| Tamu hemat | Tawaran murah, paket hemat |
| Tamu buru-buru | Pesan ulang yang biasa, tanpa basa-basi |
| Rombongan | Bantuan porsi untuk banyak orang; alergi dialihkan ke staf |
| Turis | Bahasa Inggris, rekomendasi menu khas |
| Senior non-teknis | Kalimat sederhana, tombol besar |

Nada bawaan santai sopan («Kak»); formal pilihan merchant; Inggris bila tamu menulis Inggris. Sapaan selalu memperkenalkan diri sebagai asisten AI.

## 4. Ruang lingkup

**Termasuk**

- Menu Studio «Kak Servi» (pengaturan order WhatsApp dipindah ke sini), saklar web per cabang (bawaan mati), karakter, aturan tawaran, kuota dan hasil.
- Tombol mengambang dan lembar chat di QR order: tambah, kurangi, jumlah, kartu menu, kartu keranjang dengan «Lanjut ke checkout», kartu tawaran, kuota habis, dan tombol «Panggil staf» di kepala lembar chat (hanya bila tamu punya nomor meja dan saklar Studio per cabang menyala).
- Percakapan netral kanal (kunci: kanal dan subjek). Nomor HP yang sudah dinormalkan (+62) menjadi ID tamu per merchant setelah diisi, disimpan di cookie.
- Mesin tawaran dengan kandidat dari server dan teks tetap.
- Tab Uji coba, pengukuran dengan pembagian acak, laporan Hasil.

**Tidak termasuk**

- Pembayaran atau konfirmasi pesanan di dalam chat web (dibatalkan; checkout yang sudah ada).
- Pembayaran online di WhatsApp: tetap bayar di kasir sampai gateway disetujui.
- Kalimat tawaran bebas dari model (hanya ROB-07, setelah evaluasi dan persetujuan owner).
- Tawaran dari riwayat tamu yang belum terverifikasi OTP.

## 5. Keputusan yang berlaku

| Tanggal | Keputusan | Dari |
| --- | --- | --- |
| 7 Nov 2026 | Nama Kak Servi; ilustrasi asisten perempuan rambut panjang (opsi A) sebagai bawaan; merchant dapat mengganti nama dan avatar, label «asisten AI» tetap | Owner |
| 7 Nov 2026 | Satu menu Studio «Kak Servi» memuat pengaturan order WhatsApp; ada tab Uji coba | Owner |
| 7 Nov 2026 | Chat web hanya untuk item dan jumlah; konfirmasi dan pembayaran di halaman checkout yang sudah ada | Owner |
| 7 Nov 2026 | Nomor HP yang diisi tamu disimpan di cookie dan menjadi ID tamu bagi CRM dan pihak ketiga | Owner |
| 7 Nov 2026 | Target 30 persen diukur pada nilai per pesanan; belum live, jadi angka memakai asumsi | Owner |
| 7 Nov 2026 | Kuota web terpisah dari kuota WhatsApp (web tidak lewat WhatsApp); kuota WhatsApp tetap 5.000 per bulan, ukuran kuota web 5.000 sebagai asumsi dan dapat diubah admin Servana | Owner |
| 7 Nov 2026 | Kuota tampil per store dengan konfigurasi di Studio: pemilik membagi total kuota merchant ke tiap store dan dapat mengubahnya; penambahan total lewat admin Servana (tombol «Minta tambah kuota»), swalayan bila owner mengizinkan | Owner, rancangan diasumsikan |
| 7 Nov 2026 | Pengujian di Nostro dengan pembagian 50/50 selama masa pembuktian | Owner |
| 7 Nov 2026 | Rekomendasi PM dipakai sebagai asumsi untuk pertanyaan yang belum dijawab: tawaran dari riwayat hanya untuk nomor terverifikasi; tombol web bawaan mati; item dengan pilihan wajib membuka lembar kustomisasi yang ada; teks tetap dulu | Owner (via koordinator), diasumsikan |
| 7 Nov 2026 | Semua rekomendasi riset R1 sampai R8 disetujui (`kak-servi-riset-benchmark.md` bagian 7); R1 dibatasi: «Panggil staf» hanya bila ada nomor meja, karena tanpa meja staf tidak tahu ke mana harus berjalan, dan dapat dihidupkan atau dimatikan dari Studio (saklar per cabang di menu Kak Servi). Pengerjaan lewat kartu yang tertera di sana, PR kecil ke `main`; R3 ditandatangani sebelum data pertama masuk | Owner |

Rincian dan alasan: ADR-107.

## 6. Matriks progres per fitur

| ID | Fitur | Status | Kode | Unit test | E2E | QA manual | Desain | Prod |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ROB-00 | Dokumen: PRD, ROADMAP, ADR-107 | Berjalan | Selesai | - | - | - | Selesai | - |
| ROB-01 | Menu Studio «Kak Servi» dan pengaturan | Berjalan | Sebagian | Belum | Belum | Belum | Selesai | Belum |
| ROB-02 | Percakapan netral kanal dan route web | Berjalan | Sebagian | Sebagian | Belum | Belum | - | Belum |
| ROB-03 | Tombol mengambang dan lembar chat di QR order | Berjalan | Sebagian | Sebagian | Belum | Belum | Selesai | Belum |
| ROB-04 | Tab Uji coba di Studio | Berjalan | Sebagian | Belum | Belum | Belum | Selesai | Belum |
| ROB-05 | Mesin tawaran v1 (kandidat server, teks tetap) | Berjalan | Sebagian | Sebagian | Belum | Belum | Selesai | Belum |
| ROB-06 | Pengukuran, pembagian acak, laporan Hasil | Berjalan | Sebagian | Sebagian | Belum | Belum | Selesai | Belum |
| ROB-07 | Kalimat tawaran ditulis model (divalidasi) | Belum | Belum | Belum | Belum | Belum | - | Belum |
| ROB-08 | Riset praktik terbaik dan pembanding (dokumen) | Berjalan | Selesai | - | - | - | Usulan selesai, disetujui | - |
| ROB-09 | Guardrail: filter, niat diperluas, penolakan, eskalasi, log | Berjalan | Sebagian | Belum | Belum | Belum | - | - |
| ROB-10 | Pesanan lewat chat Kak Servi: penanda dan hitungan di Hasil | Berjalan | Sebagian | Sebagian | Belum | Belum | - | Sebagian |
| ROB-12 | Tab Periksa: daftar periksa pengaturan | Berjalan | Selesai (PR) | Selesai | Belum | Belum | Selesai | Belum |
| ROB-13 | Mode mudah untuk tamu sepuh (#1110) | Berjalan | Sebagian | Sebagian | Belum | Belum | Selesai (papan «ROB PANDUAN») | Belum |
| ROB-14 | Buku menu WhatsApp (#1169) | Berjalan | Sebagian | Belum | Belum | Belum | Selesai (opsi A, gaya B, C, D) | Belum |

## 7. Desain di Figcraft

20 frame berawalan «ROB» di baris paling bawah file «Refactor UI Order»: ikon dan ilustrasi (rambut panjang bawaan; berhijab; cepol dengan headset; terang dan gelap), tombol mengambang (dengan dan tanpa label «Tanya Kak Servi»), lembar chat 390 px (sapaan, percakapan dengan kartu menu +/-, ringkasan keranjang, kartu tawaran, kuota habis), tiga cara menutup chat (tombol ×, geser ke bawah, tombol Kembali; transisi 280 ms, reduced motion memudar 120 ms), dan menu Studio «Kak Servi» (tab WhatsApp, Web, Karakter, Aturan tawaran, Kuota dan hasil, Uji coba; HP untuk Karakter dan Uji coba). Tautan hanya-lihat: `{{FIG:Kak Servi}}` (penanda; nilainya diisi dari `/mnt/project-files/servana-design/figcraft-tautan.md` setelah desainer menambahkan bagian «Kak Servi»). SVG ilustrasi: `/mnt/project-files/servana-design/kak-servi/`. Semua angka, nama menu, dan teks tawaran di desain adalah contoh.

## 8. Rincian per fitur

### ROB-00. Dokumen

**Tujuan.** PRD ini, baris di `docs/prd/README.md`, butir di `docs/ROADMAP.md`, dan ADR-107, supaya setiap bagian kode merujuk satu sumber. Issue #972.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #972, PR dokumen |
| Progres kode | Selesai | Dokumen saja |
| Desain (Figcraft) | Selesai | Bagian 7 |
| Dokumen | Ada | Kartu ini, ADR-107 |

**Pemilik.** PM ordering.

### ROB-01. Menu Studio «Kak Servi»

**Tujuan.** Satu menu untuk semua pengaturan: tab WhatsApp (pengaturan order WhatsApp yang sudah ada dipindah, alamat lama diarahkan), Web (saklar per cabang, bawaan mati), Karakter (nama tampilan, avatar, nada), Aturan tawaran (tingkat: mati, halus, aktif; kategori yang tidak boleh ditawarkan; aturan pasangan menu; paket hemat; izin promo mengikuti izin CRM), Kuota dan hasil. Tab Kuota menampilkan satu baris per store (terpakai dan batas bulan ini untuk WhatsApp dan web, persentase, peringatan 80 persen); pemilik membagi total kuota merchant ke tiap store dan mengubah pembagiannya; store yang batasnya habis berhenti memakai model tanpa menghentikan store lain; «Minta tambah kuota» memberi tahu admin Servana, yang menambah total di halaman admin. Penghitung per merchant, store, kanal, dan bulan. Tidak mengubah perilaku WhatsApp. Migrasi baru untuk pengaturan (dari 0145; cek `origin/main` dan PR terbuka saat mulai). Izin `wa_order.manage` dipakai dulu.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #979 (01a) |
| Progres kode | Sebagian | 01a merged lewat #980: entri nav «Kak Servi», `/admin/m/<slug>/kak-servi` (tab WhatsApp), `/order-wa` dialihkan permanen. 01b (issue #987): migrasi 0145 `robot_settings`, `robot_store_settings`, `robot_offer_excluded_categories`; tab Web (saklar per cabang, bawaan mati), Karakter (nama), Aturan tawaran (tingkat mati/halus/aktif, kategori yang tidak ditawarkan); `src/server/robot/settings.ts`. Pilihan avatar menunggu varian final (hanya opsi A yang ada); nada tetap di tab WhatsApp. 01b merged lewat #988. 01c (issue #990): migrasi 0146 `robot_quota_store`, `robot_quota_requests`; `chargeAiReply` dan `refundAiReply` menghitung per cabang (batas sendiri opsional, cabang penuh tidak menghentikan cabang lain); tab Kuota (per cabang, bagi total, «Minta tambah kuota»), permintaan tampil di halaman admin merchant dan ditutup saat reset. 01e (issue #1020, tanpa migrasi): tab Kuota juga menampilkan channel Web (kolam `robot_web_quota`, batas per cabang channel `web`, peringatan 80 persen, «Minta tambah kuota» web); admin platform menaikkan atau mereset kolam web di halaman merchant dengan alasan wajib, dicatat di audit platform (`web_ai_quota_adjusted`); reset kuota WhatsApp tidak lagi menutup permintaan web. Nama dan avatar (issue #1075, migrasi 0152 `robot_settings.avatar_url`/`avatar_key`): tab Karakter punya unggah gambar (pola unggah brand, dipotong persegi 256 px WebP, maksimal 5 MB) dan gambar bawaan opsi A (rambut panjang, `public/brand/kak-servi-terang.svg`) bila kosong; nama dan gambar tampil di tombol, kepala lembar, label aksesibel, dan nama pembicara di percakapan chat web. Nama menolak tanda < dan > serta karakter kontrol. Nama di sapaan WhatsApp: ROB-05g (issue #1091), hanya bila merchant menyalakan «Di WhatsApp». Belum: pilihan avatar bawaan lain (hanya opsi A yang ada). |
| Desain (Figcraft) | Selesai | Bagian 7 |
| Dokumen | Ada | Kartu ini, `docs/plans/2026-11-07-972-kak-servi.md` |

**Langkah berikutnya.** tab Uji coba (ROB-04); PR kecil ke `main`. 01d (permintaan owner 7 Nov 2026, rekomendasi R1): saklar «Panggil staf» per cabang di tab Web, bawaan menyala, migrasi 0148 (`call_staff_enabled`), kolom dibaca lewat `listStoreWeb` (fungsi `isCallStaffEnabled` dihapus di ROB-02b karena tidak dipakai); tombol tetap hanya tampil di meja bernomor. 01d diperbaiki (keputusan owner R1, issue #1013, QA di produksi): saklar tadi tidak dibaca kode tamu, jadi tombol hanya bergantung pada «Panggil pelayan» cabang. Kini tombol tampil bila ada meja, «Panggil pelayan» menyala (kanal Makan di tempat mode QR meja), dan saklar «Panggil staf» cabang menyala (`isCallStaffEnabled`, dibawa lewat `entry.tableService.callStaff` dan pembacaan langsung meja); tab Web menjelaskan bila tombol belum tampil karena layanan meja mati atau mode bukan QR meja. **Pemilik.** Engineering.

### ROB-02. Percakapan netral kanal dan route web

**Tujuan.** Kunci percakapan dan draf menjadi (kanal, subjek). Route handler server untuk web; model dan kunci tidak ke browser. Nomor HP yang diisi tamu disimpan di cookie; tanpa OTP, nomor hanya menautkan pesanan ke CRM dan mengisi otomatis. Batas per sesi (30 pesan model, asumsi) dan per IP. Risiko jalur uang dan data: rencana wajib.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Inti bersama dan aturan tawaran: #981. Route web: issue #1013 (02b) |
| Progres kode | Sebagian | 02b: `POST /order/<slug>/kak-servi` (`src/app/order/[tenantSlug]/kak-servi/route.ts`) memanggil pembaca `order-agent` yang sama dengan WhatsApp lewat `src/server/robot/web-chat.ts`; mengembalikan aksi keranjang bertipe (`add`, `set`, `choose`, `remove`) dengan nama dan harga dari katalog DB, pesanan sebagian disertai `unmatched`. Hanya cabang dengan `web_enabled` dan `wa_order_settings.ai_enabled`, dan hanya bila model terpasang (tamu tetap tanpa model di produksi sampai evaluasi 40 kalimat). Batas 30 pesan model per sesi (cookie acak) per hari dan 120 per alamat per jam (`kak_servi_session`, `kak_servi_ip`; asumsi). Kuota web terpisah: kolam merchant `robot_web_quota` (5.000, migrasi 0149) dan hitungan serta batas per cabang di `robot_quota_store` channel `web`; panggilan gagal mengembalikan kuota. Nomor HP tidak ikut route (penautan ke CRM tetap di checkout, tanpa OTP). |
| Unit test | Sebagian | `tests/kak-servi-web-chat.test.ts` (DB), `tests/kak-servi-web-route.test.ts`, `tests/kak-servi-chat-dom.test.ts` |
| Dokumen | Ada | Kartu ini, ADR-107, `docs/plans/2026-11-07-1013-kak-servi-route-web.md` |

**Belum (02b).** Tampilan dan reset kolam web di Studio dan admin Servana, tab Kuota untuk batas cabang web (kolom sudah ada, hanya channel `wa` yang tampil), tawaran di jalur model (ROB-05), token per pesan web (ROB-06), cookie nomor HP. **Langkah berikutnya.** Evaluasi 40 kalimat dijalankan ulang di kode baru oleh QA dan Hermes sebelum admin memasang model di produksi. Evaluasi terakhir (6 Nov, 32 ok, 8 unclear, 0 gagal; `docs/qa/2026-11-06-ord12-eval-hasil2/`) memakai kode sebelum perubahan ini; perubahan ini hanya memindahkan kontrak tipe, jadi hasilnya tidak diharapkan berubah, tetapi itu belum dijalankan ulang. **Hapus item lewat chat (issue #1068, tanpa migrasi).** Maksud `remove` ada di pembaca bersama (`remove_from_order`; `kind: "remove"` berisi id menu utuh, tanpa jumlah). Web: aksi keranjang `remove`, KakServiChat menghapus satu baris keranjang untuk menu itu; tidak ada di keranjang atau ada beberapa baris dengan pilihan berbeda dikatakan dan tidak ditebak. WhatsApp: baris menu itu keluar dari draf, ringkasan diulang dengan BENAR/GANTI/TAMBAH/STAF yang sama, draf yang kosong dibuang. Jumlah («kurangi 1», «0») bukan hapus: pembaca meminta tamu menjelaskan, tidak ada pengurangan sebagian. Tiga teks `hapus*` (`hapustidakada`, `hapusbanyak`, `hapustidakjelas`; `hapuskosong` sudah berpola papan) ditulis ulang mengikuti pola kalimat papan desain, kata «hapus» dari «Ganti atau hapus dari keranjang». Dua belas kalimat hapus sudah dijalankan bersama 40 kalimat ke model sungguhan, dua putaran, 8 Nov 2026: 6 dibaca hapus, 6 bertanya balik, 0 gagal, 40 kalimat lama tidak berubah (32 ok, 8 unclear); hasil dan sisa temuan di `docs/qa/2026-11-08-eval-hapus/`. **Pemilik.** Engineering.

### ROB-03. Tombol mengambang dan lembar chat di QR order

**Tujuan.** Sesuai bagian 7. Tombol 56 px di atas bilah keranjang dengan safe area. Chat hanya tambah, kurangi, jumlah; item dengan pilihan wajib membuka lembar kustomisasi yang ada; «Lanjut ke checkout» membuka halaman checkout. Aksesibilitas: nama untuk semua kontrol, fokus terjaga di lembar, `aria-live` untuk balasan, reduced motion, kontras. Kuota habis: lembar tetap bisa dipakai tanpa model.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #978 |
| Progres kode | Sebagian | R1, R4, R5 di chat web (#1008): «Panggil staf» hanya di meja dengan layanan meja dan saklar «Panggil staf» cabang menyala, kartu tawaran dengan «Tidak, terima kasih» dan «Tawaran ini tidak pas», baris alasan hanya bila datanya ada. Tombol dan lembar chat dengan jawaban contoh (tanpa model); tombol hanya muncul di cabang yang saklar webnya menyala di Studio (`robot_store_settings.web_enabled`, bawaan mati; env sementara dihapus); route model di ROB-02b (#1013): balasan model, aksi keranjang dari server, catatan «Asisten AI sedang tidak menjawab» saat model mati atau batas tercapai; pencarian menu tetap jalan |
| Unit test | Sebagian | `tests/kak-servi-chat-dom.test.ts` |
| Desain (Figcraft) | Selesai | Bagian 7 |

**ROB-03b (disetujui owner 7 Nov 2026, issue #986).** Pilihan wajib dan kustomisasi berjenjang di dalam chat: pola hibrid (lembar yang sama, kartu «mulai dari», ringkasan pilihan di chat dengan «Ubah», porsi berbeda, item lebih dalam dari tiga tingkat dipilih di menu). Kode dan tes ada; rincian, penelusuran per persona (bukan uji pengguna), dan yang belum dikerjakan: `kak-servi-kustomisasi-web.md`. Belum diuji pada tamu sungguhan.

**ROB-03c (issue #1106).** Jumlah dan pilihan yang diketik tamu ("nasi goreng 3 pedas") tidak lagi hilang di chat web. Aksi `choose` dari server kini membawa `qty` dan `options` (id opsi menu yang sudah diperiksa server terhadap menu itu); kartu «Perlu pilihan dulu» membuka lembar dengan jumlah itu dan opsi itu sudah terpilih (`startSelections`), sisanya tetap pilihan bawaan toko. Jumlah eksak ("100 porsi" tetap 100, di atas batas per menu dikatakan, tidak dipotong), ukuran tidak ditebak, pilihan wajib yang tidak diketik tamu tetap dipilih atau ditanyakan tamu, dan tamu masih menekan «Tambah» sendiri. Menu yang sama dengan pilihan berbeda jadi kartu berbeda. Id opsi yang sudah tidak ada di halaman dibiarkan untuk dipilih tamu. Tes: `tests/kak-servi-web-chat.test.ts`, `tests/kak-servi-chat-dom.test.ts`. Catatan ("tanpa bawang", paling banyak 80 huruf, hanya kata tamu, hanya bila toko mengizinkan catatan) kini ikut (issue #1114): baris biasa masuk keranjang dengan catatan itu sebagai baris sendiri, lembar opsi membuka kolom catatan dengan isi itu.

**ROB-03c (permintaan owner 8 Nov 2026, issue #1102).** Balasan di chat web tampil bertahap, sekitar 30 karakter per detik per kata, titik mengetik 400 sampai 900 ms dulu (papan Figcraft «ROB gerak chat», `replyReveal` di `src/lib/motion.ts`, angka usulan yang diuji). Server tetap menyusun dan memeriksa balasan penuh; klien hanya menampilkannya. Kartu dan tombol muncul setelah teks selesai; reduced motion tampil langsung; scroll halus dan tidak menarik tamu yang menggulir ke atas («Ke pesan terbaru»); teks penuh dibacakan sekali. Rencana: `docs/plans/2026-11-08-1102-kak-servi-balasan-bertahap.md`. QA perlu cek di 390 px dengan dan tanpa reduced motion.

**Pemilik.** Engineering.

### ROB-04. Tab Uji coba

**Tujuan.** Chat simulasi per cabang dan kanal dengan menu dan model sungguhan; panel hasil bacaan model, kandidat tawaran dan alasannya, token dan biaya per pesan; tanpa pesanan secara bawaan; «Buat pesanan uji» memakai mekanisme pesanan uji (ADR-058, ADR-079); kirim ke nomor uji untuk WhatsApp. Pemakaian dihitung terpisah, batas 50 pesan per hari per merchant (asumsi).

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #998 (04a) |
| Progres kode | Sebagian | 04a: tab `/kak-servi/uji-coba`, pembaca model sungguhan terhadap menu satu cabang, hasil bacaan dan token, batas 50 per hari per merchant (migrasi 0147 `robot_test_runs`), tanpa pesanan dan tanpa kuota tamu. Belum: «Buat pesanan uji», kirim ke nomor uji, simulasi per kanal, kandidat tawaran dan biaya (menunggu ROB-02 dan ROB-05). |
| Desain (Figcraft) | Selesai | Bagian 7 |

**Pemilik.** Engineering.

### ROB-05. Mesin tawaran v1

**Tujuan.** Server menyusun kandidat; model memilih di antaranya; teks dari templat tetap per nada. Delapan cara: pelengkap setelah menu utama; «sering dipesan bareng» dari data toko; paket hemat buatan merchant; naik ukuran atau tingkat; pendorong ambang (hadiah diatur merchant); tanya jumlah orang; menu favorit dan «coba menu baru» untuk nomor terverifikasi; konteks waktu dan jenis pesanan. Aturan keras di ADR-107. Tiap cara punya saklar sendiri dan log sendiri.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #1022 (05a) |
| Progres kode | Sebagian | 05a: tiga cara di chat web (pelengkap dari aturan pasangan menu, «sering dipesan bareng» dari `crm_item_affinities` dengan lift di atas 1, konteks jam dan jenis pesanan dari pesanan lunas cabang 90 hari); `src/server/robot/offers.ts` (aturan keras, kategori dikecualikan), `offer-service.ts`, route `POST /order/<slug>/kak-servi/offer`; migrasi 0150 (`robot_settings.offer_ways_off`, `robot_offer_log` dengan kanal, cara, dish, id sesi ter-hash, peristiwa shown/accepted/declined/not_fit); tingkat mati/halus/aktif dan saklar per cara di tab Aturan tawaran; teks dari templat tetap per nada. Tawaran di web mati sampai merchant memilih tingkat. WhatsApp tidak diubah. Model belum memilih di antara kandidat (urutan peringkat saja; pilihan model menunggu ROB-07). Rencana: `docs/plans/2026-11-07-1022-kak-servi-tawaran-v1.md`. 05c, 05d, 05e (issue #1073, PR #1079, rencana `docs/plans/2026-11-08-1073-kak-servi-cara-tawaran-cde.md`): tiga cara baru hanya di tingkat Aktif dan hanya di lengan penuh, tiap cara dengan saklar sendiri dan baris log sendiri (migrasi 0154: ambang dan hadiah, `dish_id` boleh kosong, kolom `answer`); merchant yang sudah menyimpan aturan tidak melihat cara baru sampai mencentangnya. 05b paket hemat (issue #1086, migrasi 0156): cara ke-7 `bundle`, tingkat Aktif dan lengan penuh, saklar dan log sendiri; chat kini juga meminta tawaran setelah «Tambah» pada menu tanpa pilihan. Perbaikan (issue #1082, PR #1083): harga baris dihitung dengan aturan yang sama di server dan halaman (semua opsi, bertingkat, dengan jumlah), dan usul porsi tidak lagi tertahan oleh naik ukuran pada menu yang sama. 05g (issue #1091, migrasi 0157): lihat kartu ROB-05g. 05f (issue #1096, migrasi 0158): cara ke-8 `favourite` dan ke-9 `newdish` untuk tamu terverifikasi, lihat kartu ROB-05f. Belum: tangkapan layar 390 px dan penanda grup ukuran di Studio. |
| Desain (Figcraft) | Selesai | Bagian 7 |

**Kartu lanjutan (belum dikerjakan, tiap cara punya saklar dan log sendiri di struktur 05a):**

| ID | Cara | Catatan |
| --- | --- | --- |
| ROB-05b | Paket hemat buatan merchant | Berjalan di lengan penuh (issue #1086, migrasi 0156). Merchant memilih satu item menu sebagai paket dan 2 sampai 4 item yang diganti (bagian Paket hemat di tab Aturan tawaran, paling banyak 20 paket). Muncul bila keranjang memuat semua item itu tanpa pilihan khusus dan harga paket di cabang dan kanal itu lebih murah dari jumlah harganya; hematnya dibaca dari menu, tidak diketik. Tombol «Jadikan paket» mengganti satu porsi tiap item dengan satu paket. Paket tidak memakai promo CRM: harganya harga item menu biasa, jadi `promo` tetap kosong. Paket yang punya pilihan wajib tidak ditawarkan (asumsi: ditambahkan dengan satu tekan). |
| ROB-05c | Naik ukuran atau tingkat | Berjalan di lengan penuh (issue #1073, PR #1079). Grup wajib dan tunggal yang namanya memuat ukuran, size, porsi, tingkat atau level; tawaran satu langkah di atas pilihan tamu, selisih per item dari DB per cabang dan kanal; tombol «Ganti ke X» mengganti pilihan di baris keranjang. Penanda grup ukuran eksplisit di Studio belum ada (asumsi nama grup). |
| ROB-05d | Pendorong ambang (hadiah diatur merchant) | Berjalan di lengan penuh (issue #1073, PR #1079, migrasi 0154). Ambang rupiah dan hadiah singkat diisi di tab Aturan tawaran (keduanya atau tidak sama sekali, 1.000 sampai 5.000.000, hadiah sampai 60 huruf, tanpa kata «toko»); muncul hanya bila selisih ke ambang kurang dari 30 persen ambang dan keranjang belum melewatinya. Subtotal dihitung dari harga dish dan opsi tingkat pertama di katalog (perkiraan). Kak Servi hanya menyebut hadiah; pemberiannya diatur merchant. |
| ROB-05e | Tanya jumlah orang | Berjalan di lengan penuh (issue #1073, PR #1079). «Untuk berapa orang?» dengan tombol 1 sampai 5+ dan «Lewati», sekali per percakapan, di luar batas dua tawaran. Jawaban dicatat di baris pertanyaan (`robot_offer_log.answer`); server mengusulkan porsi yang kurang di baris terbaru (paling banyak 4), keranjang berubah hanya pada tombol «Tambah N». |
| ROB-05f | Favorit dan «coba menu baru» | Berjalan di lengan penuh (issue #1096, migrasi 0158, rencana `docs/plans/2026-11-08-1096-kak-servi-favorit-menu-baru.md`). Dua cara dengan saklar dan log sendiri (`favourite`, `newdish`), tingkat Aktif. **Hanya tamu yang nomornya sudah dibuktikan dengan kode**: di web sesi tamu `servana_member` yang terverifikasi, di WhatsApp nomor yang identitas teleponnya berstatus terverifikasi. Nomor yang hanya diketik, sesi anonim, sesi yang sudah «Bukan saya» atau kedaluwarsa: tidak ada tawaran dan tidak ada pesanan yang dibaca; teman semeja tidak melihat riwayat tamu lain karena yang membuka riwayat adalah cookie anggota di perangkat tamu itu, bukan sesi obrolan atau QR meja. Favorit: menu yang tamu itu pesan sedikitnya dua kali (dua pesanan berbeda) di cabang ini dalam 180 hari terakhir, yang paling sering dulu. Menu baru: menu yang dibuat dalam 30 hari terakhir, setelah pesanan pertama tamu itu di merchant, dan belum pernah dipesannya di cabang mana pun. Pesanan yang dihitung: `crm_orders.counted_spend > 0` milik pelanggan itu (aturan yang sama dengan hitungan afinitas), jadi pesanan uji dan batal tidak ikut. Teks tetap per nada, hanya nama dan harga dari DB, tanpa jumlah atau tanggal riwayat dan tanpa klaim rasa. Log memakai hash berkunci sesi, tanpa nomor dan tanpa ID pelanggan. Merchant yang sudah menyimpan aturan tidak melihat dua cara ini sampai mencentangnya. Asumsi: ambang dua pesanan, 180 dan 30 hari, hanya cabang ini untuk favorit, WhatsApp ikut bila nomornya pernah terverifikasi (balasan hanya ke nomor itu sendiri). Belum: ajakan masuk dengan kode dari chat bagi tamu yang belum terverifikasi. |
| ROB-05g | Tawaran di WhatsApp | Berjalan di belakang saklar (issue #1091, migrasi 0157, rencana `docs/plans/2026-11-08-1091-kak-servi-tawaran-whatsapp.md`). Mesin yang sama (`offerForWa`, `subjectHash("wa", ...)`, log `robot_offer_log` kanal `wa`), saklar «Di WhatsApp» di tab Aturan tawaran (`robot_settings.wa_enabled`, bawaan mati: tanpa saklar semua teks WhatsApp tetap seperti sekarang). Saklar nyala: sapaan menyebut nama Karakter («Aku Kak Servi, asisten AI …») dan ringkasan pesanan bisa membawa satu tawaran di pesan yang sama, templat per nada, harga dari DB, paling banyak dua per percakapan dan tidak ada setelah TIDAK. Dibalas **YA** (juga iya, mau, boleh) atau **TIDAK**; "oke" bukan YA karena setelah ringkasan berarti pesanan benar. YA menerapkan lewat `applyWaLines` dan menulis ringkasan baru yang dikonfirmasi BENAR; pesan lain, BENAR termasuk, membiarkan tawaran lewat dan BENAR mengonfirmasi ringkasan di atasnya apa adanya. YA hanya masuk percakapan bila ada tawaran menunggu (`wa_order_conversations.pending_offer`); YA lain tetap kata CRM. Cara: pelengkap, sering bareng, konteks, paket hemat, naik ukuran, pendorong ambang; menu dengan pilihan wajib tidak ditawarkan sebagai tambahan polos. **Tanpa pertanyaan jumlah orang** (jawabannya angka telanjang, yang percakapan baca hanya untuk pertanyaannya sendiri). Lengan: nomor ditetapkan sekali di ringkasan pertama (kanal `wa`), pembanding tidak mendapat tawaran, dan pesanan membawa `robot_arm` dan `robot_assignment_id` (laporan Hasil menghitung semua kanal). Teks WhatsApp tawaran dan sapaan adalah teks rekayasa sampai papan desain menulisnya. Keputusan owner: apakah Nostro menyalakannya. |

**Pemilik.** Engineering.

### ROB-06. Pengukuran dan laporan Hasil

**Tujuan.** Pembagian acak ditetapkan sekali per sesi web atau per nomor WhatsApp, sebelum tamu bisa membuka chat; tiga kelompok: pembanding, inti (cara 1, 2, 8), penuh. Laporan Hasil di Studio: kenaikan nilai per pesanan dengan rentang 95 persen, tingkat diterima per cara, metrik pengaman. Cara yang tidak terbukti dimatikan. Nostro 50/50 selama masa pembuktian, lalu 10 persen pembanding tetap. Sebelum itu, analisis hanya-baca pesanan lunas Nostro bila owner memberi datanya. Ukuran sampel (daya 80 persen, kesalahan 5 persen, simpangan baku 0,8 kali rata-rata): kenaikan 20 persen sekitar 250 pesanan per kelompok, kenaikan 10 persen sekitar 1.000.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | 06a (pembagian acak): issue #1062, migrasi 0153. 06b (laporan Hasil): issue #1072, PR #1074 terbuka, tanpa migrasi |
| Desain (Figcraft) | Selesai | Bagian 7 |

**Dibagi.** 06a pembagian acak (dikerjakan); 06b laporan Hasil di Studio (issue #1072, PR #1074 terbuka).

**Sudah (06a, issue #1062).** Sesi web ditetapkan sekali ke pembanding, inti atau penuh dari hash berkunci sesi (rahasia `CRM_UNSUBSCRIBE_SECRET`), lewat `POST /order/<slug>/kak-servi/arm` sebelum tombol Kak Servi tampil; pembanding tidak melihat tombol atau tawaran, inti hanya cara 1, 2 dan 8 (pelengkap, sering bareng, konteks), penuh semua cara yang aktif. Penetapan ditulis sekali di `robot_arm_assignment`, jadi mengubah bobot tidak memindahkan tamu. Bobot per merchant dipilih di tab Aturan tawaran: tidak dibagi (bawaan, semua penuh), masa pembuktian (50 pembanding, 25 inti, 25 penuh) atau pembanding tetap (10, 45, 45). Tidak berlaku bila tingkat tawaran Mati. Lengan tercatat di `robot_offer_log.arm` dan di `orders.robot_arm` (id penetapan dikirim bersama pesanan, pola yang sama dengan tawaran diterima), supaya 06b bisa menghitung nilai per pesanan per lengan.

**Sudah (06b, issue #1072).** Tab «Hasil» di menu Kak Servi (izin `wa_order.manage` yang sama, hanya untuk akses ke semua cabang), periode 7 atau 30 hari: sesi, pesanan dan pesanan lunas per kelompok; nilai rata-rata per pesanan (rupiah utuh); kenaikan inti dan penuh terhadap pembanding dengan rentang 95 persen (selisih dua rata-rata cara Welch, dihitung di `src/server/robot/results-stats.ts`, bukan bootstrap: hasil tetap sama tiap dimuat dan tidak butuh pesanan mentah); tingkat diterima per cara; metrik pengaman (tingkat «tidak pas», tawaran ditolak, pesanan batal, pesanan per sesi). Aturan R3 menampilkan «Belum cukup data», «Terbukti» atau «Tidak terbukti»: terbukti bila batas bawah rentang 95 persen di atas Rp0 dan pesanan per sesi tidak turun lebih dari 2 poin dari pembanding. **Ambang ukuran sampel: 250 pesanan lunas di tiap kelompok yang dibandingkan** (angka PRD untuk kenaikan 20 persen; asumsi bahwa angka yang sama dipakai sebagai syarat minimum, bukan hanya perkiraan daya). Pesanan uji tidak dihitung, semua kueri berskop `merchant_id`. Sekalian dari review #1069: tab Aturan tawaran menampilkan «Kustom» bila bobot di luar tiga pilihan (bobot tidak diubah). Pemeriksaan jalur «Panggil pelayan» untuk tamu pembanding: panel layanan meja (`TableServicePanel` di `MenuExperience`) tampil di menu terlepas dari Kak Servi, jadi tamu pembanding di meja bernomor tetap bisa memanggil pelayan; tidak ada jalur yang hilang.

**Tindak lanjut (issue #1080, migrasi 0155).** Pesanan kini membawa `robot_assignment_id`; sesi sebuah periode adalah tamu yang dibagi dalam periode atau yang memesan di dalamnya, sehingga «pesanan per sesi» tidak membesar pada tamu yang dibagi lebih awal (pesanan sebelum 0155 tidak punya id dan tidak menambah sesi). Periode ketiga «Sejak peluncuran» (sejak penetapan pertama merchant) karena 250 pesanan per kelompok butuh berminggu-minggu. Halaman mencatat bahwa inti dan penuh diuji terhadap satu pembanding tanpa koreksi banyak-uji: satu «Terbukti» adalah sinyal untuk terus memantau.

**Belum.** Filter cabang di laporan (penetapan lengan tidak punya `store_id`; butuh migrasi baru (nomor menyusul) yang menambah kolom itu), laba kotor per pesanan, berhenti otomatis saat konversi turun, konversi keranjang ke pesanan sungguhan (sekarang pesanan per sesi sebagai pengganti); Nostro belum dinyalakan di produksi.

**Pemilik.** Engineering; PM ordering untuk membaca hasil.

### ROB-07. Kalimat tawaran ditulis model

**Tujuan.** Satu kalimat (maksimal 140 karakter) hanya dari kandidat server, divalidasi, jatuh ke templat bila gagal. Hanya setelah evaluasi dan persetujuan owner; mengubah ADR-090 lebih jauh.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Belum | Menunggu hasil ROB-06 dan persetujuan owner |

**Pemilik.** Engineering; owner memutuskan.

### ROB-08. Riset praktik terbaik dan pembanding

**Tujuan.** Membandingkan Kak Servi dengan praktik dan produk lain (Domino's, McDonald's, Starbucks, GoFood, GrabFood, Kopi Kenangan, vendor chat WhatsApp, studi kios versus kasir, survei konsumen Indonesia), membuat persona simulasi berlabel (wawancara sungguhan tidak dijalankan), dan memberi rekomendasi. Dokumen: `kak-servi-riset-benchmark.md`. Issue #1002.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #1002, PR dokumen |
| Dokumen | Ada | `kak-servi-riset-benchmark.md` |
| Desain (Figcraft) | Usulan selesai | 6 frame «ROB USULAN» (390 px, terang dan gelap) di baris paling bawah «Refactor UI Order»; disetujui owner 7 Nov 2026 (ditandai USULAN di frame sampai Desain menggantinya). R1 («Panggil staf» di kepala chat hanya bila ada nomor meja dan saklar Studio menyala; perlu varian frame tanpa tombol untuk tamu tanpa meja), R4 («Tawaran ini tidak pas»), R5 (baris alasan di kartu tawaran) |

**Temuan utama.** Tidak ada bukti independen bahwa asisten chat menaikkan nilai pesanan; angka 15 sampai 38 persen berasal dari vendor. Satu-satunya observasi yang metodenya terbaca: kios 13 sampai 16 persen lebih tinggi daripada kasir, kemungkinan karena tamu tidak merasa dinilai, bukan karena tawarannya. Target 20 sampai 30 persen di atas angka itu. Wawancara tidak dijalankan (owner, 7 Nov 2026); nada dan batas tawaran dikunci dari benchmark, dan pengukuran tiga lengan serta aturan R3 menjadi pengaman setelah rilis.

**Langkah berikutnya.** R1 sampai R8 final berdasarkan benchmark; wawancara dan pengamatan GoFood/GrabFood (R6) tidak dilakukan (owner, 7 Nov 2026). R3 (aturan keputusan uji) dan R2 (tiga lengan) masuk ROB-06 sebagai pengaman setelah rilis. **Pemilik.** PM ordering.

### ROB-09. Guardrail agar Kak Servi tidak dipakai untuk hal sensitif

**Tujuan.** Menjaga Kak Servi tetap pada urusan pesan: menolak dengan sopan topik di luar menu, data pribadi dan data merchant, injeksi prompt, nasihat medis atau hukum, politik dan SARA, kata kasar; memanggil staf untuk darurat, ancaman, dan keluhan; tidak menguras kuota. Dokumen: `kak-servi-guardrail.md`. ADR-108 (usulan). Issue #1015.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #1015, PR dokumen |
| Dokumen | Ada | `kak-servi-guardrail.md`, 90 kalimat serangan dan 21 pesanan biasa di `docs/qa/2026-11-07-guardrail/` |
| Kode | Sebagian | Disetujui owner (delegasi ke praktik terbaik, 7 Nov 2026). 09b (issue #1017): filter `screenGuestText`, enam niat baru, `Record` niat di WhatsApp, teks tiga nada, web; tanpa migrasi, tanpa kuota untuk pesan yang tertangkap. Belum: 09d cermin balik dan log (C4, C5), 09e batas dan eskalasi prioritas (C6), 09f Hasil dan Uji coba, 09g Info cabang |
| Desain (Figcraft) | Diminta | Satu frame «ROB Penolakan» belum ada; memakai gelembung chat yang ada |

**Temuan utama.** Keluaran model sudah bertipe dan semua balasan teks tetap, jadi risiko insiden chatbot publik (harga dijanjikan, refund karangan, umpatan oleh model) tidak punya jalur. Celahnya ada di sekeliling model: semua yang bukan pesanan jatuh ke `off_topic`, route web tidak punya pemeriksaan alergi tanpa model, pesan di luar topik tetap memakai kuota, teks tamu dicerminkan ke layar dan dapur, nomor kartu atau OTP tersimpan 90 hari. **Langkah berikutnya.** QA menjalankan set uji pada `main` untuk dasar; lalu rencana di `docs/plans/` dan PR kode kecil. **Pemilik.** PM ordering dan engineering.

### ROB-10. Pesanan lewat chat Kak Servi: penanda dan hitungan di Hasil

**Tujuan.** Pemilik melihat berapa pesanan dibuat lewat chat Kak Servi, tanpa data pribadi. Issue #1107. Sumber: uji kesiapan QA 8 Nov 2026 (persona simulasi, hipotesis). Rencana: `docs/plans/2026-11-08-1107-tanda-kak-servi-counter.md`. Manual: `docs/manual/ordering/tanda-kak-servi.md`.

**Keputusan owner lewat PM (8 Nov 2026).** Tanda «Dari Kak Servi» di layar kasir dan di tiket dapur disembunyikan: tidak ada tanda di Counter web atau tiket. Yang dipertahankan: kolom `orders.via_robot` (migrasi 0161) dan hitungan di tab Hasil. «Panggil staf dengan pesan terakhir» ditahan (#1126).

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #1107; #1127 (kolom dan pengisian), hitungan Hasil, tanda di layar dicabut |
| Kode | Sebagian | #1127: migrasi 0161 `orders.via_robot`, `viaRobot` di input pesanan web dan WhatsApp, `viaKakServi` aditif di daftar dan rincian API Counter. Hasil: `viaChat` di `src/server/robot/results.ts` dan baris «Pesanan lewat chat Kak Servi» di tab Hasil. Tidak ada tanda di Counter dan tiket |
| Unit test | Sebagian | Parse dan memori tab di `tests/offer-attribution-parse.test.ts`; label di basis data di `tests/offer-link.test.ts` dan hitungan Hasil di `tests/robot-results.test.ts` (dijalankan CI) |
| Desain (Figcraft) | - | Tidak ada UI baru di layar kasir |
| Dokumen | Ada | Rencana, manual `docs/manual/ordering/tanda-kak-servi.md`, kartu ini |

**Alur per persona** (simulasi, belum diuji dengan pengguna nyata).

| Persona | Langkah | Hasil yang diharapkan |
| --- | --- | --- |
| Pemilik | Studio, Kak Servi, tab Hasil; pilih periode | Satu baris «Pesanan lewat chat Kak Servi: N» untuk periode itu, di bawah penjelasan cara menghitung |
| Manajer | Hal yang sama, dengan akses semua cabang | Sama; tanpa akses semua cabang, halaman Hasil menjelaskan perlu akses itu |
| Kasir dan dapur | Tidak ada perubahan | Tidak ada tanda di Counter dan tiket |
| Tamu | Memesan lewat chat | Tidak ada perubahan yang terlihat |

**Kasus tepi.** Belum ada pesanan lewat chat: angka 0. Pesanan lama (sebelum 0161): tidak dihitung. Pesanan uji, batal, kedaluwarsa, dan menunggu bayar: tidak dihitung. Tamu menambah lewat chat lalu menghapus itemnya: tetap dihitung (label, bukan klaim penjualan). Tab ditutup atau penyimpanan diblokir: pesanan tidak dihitung, tetap sah. Merchant lain: tidak ikut (kueri berskop `merchant_id`).

**Kriteria selesai** (bisa diuji).
- Angka sesuai periode, hanya pesanan merchant itu, tanpa uji, batal, kedaluwarsa, menunggu bayar.
- Angka tidak memuat nomor telepon atau teks tamu.
- Aksesibilitas: baris memakai teks biasa dengan `role="status"`, kontras dan fokus mengikuti halaman Hasil yang ada.
- Panduan: satu kalimat di halaman Hasil dan halaman manual.

**Panduan pengguna.** Teks layar: «Pesanan lewat chat Kak Servi: N pada periode ini (web dan WhatsApp, tanpa pesanan uji dan batal).» Manual: `docs/manual/ordering/tanda-kak-servi.md`.

**Cara mengukur setelah rilis.** Pesanan lewat chat per minggu dibanding saklar Kak Servi menyala; bandingkan dengan jumlah sesi di tabel Hasil. Hipotesis sampai ada angka sungguhan.

**Dipecah ke issue lanjutan.** ROB-10b (#1126): «Panggil staf» menampilkan pesan terakhir tamu; ditahan.

**Risiko.** Penanda di web adalah klaim peramban; dampaknya hanya angka laporan, bukan uang atau akses. **Pemilik.** PM ordering dan engineering.

### ROB-12. Tab Periksa: satu daftar yang memeriksa pengaturan

**Tujuan.** Pemilik baru melihat dalam satu daftar apa yang masih kurang agar Kak Servi tampil dan bekerja, dengan tautan ke halaman yang memperbaikinya. Hanya membaca; tidak mengubah pengaturan.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #1109, PR kecil pertama (tab lengkap, tanpa migrasi) |
| Progres kode | Selesai di PR | `src/server/robot/check.ts` (`getKakServiChecks`: Info cabang, Kak Servi di halaman pesan, «Panggil staf», Nomor WhatsApp opsional, Kuota; memakai ulang `getReadiness`, `listStoreWeb`, status kuota), tab `kak-servi/periksa`. Tanpa migrasi. Info cabang menunjuk ke menu Cabang karena Kak Servi tidak punya tab itu. |
| Unit test | Selesai | `tests/kak-servi-check.test.ts` (DB): urutan baris, tautan per merchant, «Panggil staf» tanpa layanan meja, kuota habis dan batas cabang, hanya membaca |
| QA manual | Belum | Cek 390 px, pembaca layar, merchant baru tanpa bantuan |
| Desain (Figcraft) | Selesai | Spesifikasi papan «Kak Servi #1109 periksa pengaturan» |
| Dokumen | Ada | `docs/manual/ordering/kak-servi-periksa.md`, `docs/plans/2026-11-08-1109-kak-servi-periksa.md` |

**Cara mengukur.** Merchant baru sampai baris wajib Periksa Siap dalam 10 menit tanpa bantuan (stopwatch pada sesi QA; persona simulasi sampai ada pengguna nyata); jumlah pertanyaan ke staf soal tombol yang tidak tampil. Ambang usulan. **Pemilik.** Engineering.

### ROB-13. Mode mudah untuk tamu sepuh

**Tujuan.** Pilihan «Mode mudah» di chat web: menu dalam daftar besar yang tinggal diketuk, tanpa mengetik dan tanpa kartu tawaran, «Panggil staf» menonjol bila ada nomor meja. Issue #1110.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Selesai | Issue #1110, PR #1135; tetap pilihan tamu (keputusan 8 Nov 2026) |
| Kode | Sebagian | `KakServiEasy.tsx` dan sedikit perubahan `KakServiChat.tsx`. Mati sampai tamu mengetuk «Mode mudah»; pilihan diingat di peramban (localStorage, bukan data merchant). Daftar: menu tersedia, favorit dulu, delapan per halaman («Menu lainnya»). Tanpa tawaran dari server. «Panggil staf» besar hanya di meja dengan saklar cabang menyala. Lembar opsi menu tetap yang lama, huruf dan tombolnya dibesarkan lewat CSS. Tanpa migrasi |
| Unit test | Sebagian | `tests/kak-servi-chat-dom.test.ts` (Mode mudah) |
| Desain (Figcraft) | Selesai | Papan «ROB PANDUAN» dan «ROB TINJAUAN persona», bagian Kak Servi #1110 |
| Panduan | Ada | Teks bantuan di layar; `docs/manual/ordering/mode-mudah.md` |

**Ukuran desain.** Huruf 20 px, kontras 7:1 (teks `#14110f` dan `#4a3f39` di putih; tombol aksi putih di `#14110f`, tidak bergantung warna merchant), target sentuh 56 sampai 64 px, fokus bergaris 4 px.

**Keputusan (8 Nov 2026, praktik terbaik, wawancara tidak dijalankan).** Mode ini tetap pilihan tamu, bukan bawaan: produk sejenis menaruh mode besar atau sederhana sebagai pilihan yang diingat, tidak dipaksakan. Bawaan baru dipertimbangkan bila ukuran di bawah menunjukkan manfaat, dengan pengaman seperti ROB-08. Ukuran: tamu sepuh memesan dua item tanpa mengetik dan tanpa bantuan staf; persen sesi Mode mudah yang memakai «Panggil staf» (peristiwa `order.kak_servi_easy`). Belum ada: ketuk «Pesanan» dan «Bayar» khusus (memakai halaman yang ada), mode di WhatsApp, kategori di daftar.

### ROB-14. Buku menu WhatsApp

**Tujuan.** Di awal chat WhatsApp, bila tamu belum menyebut menu, Kak Servi mengirim buku menu: beberapa gambar PNG berisi semua menu dengan harga dan kustomisasi lengkap (grup pilihan, wajib, min/max, tambahan harga, sampai 5 tingkat). Issue #1169.

| Dimensi | Status | Bukti dan tautan |
| --- | --- | --- |
| Status keseluruhan | Berjalan | Issue #1169; rencana `docs/plans/2026-11-08-1169-buku-menu-wa.md` |
| Kode | Sebagian | Render (`src/server/order/wa/menu-book.ts`, `next/og`, tanpa browser, font Figtree di repo) dan penyimpanan (`menu-book-store.ts`, migrasi 0168 `menu_books`, satu baris per cabang, sidik jari, gagal menyimpan halaman lama). Tugas harian: `refreshDueMenuBooks` di tick menit (dari 06.00 waktu cabang, sekali sehari per cabang, hanya merchant yang menyalakan order WhatsApp, coba ulang yang gagal setelah 30 menit, 3 cabang per tick). Studio: kartu «Buku menu» di Kak Servi > WhatsApp (daftar per cabang, status, pratinjau halaman, tombol «Buat buku menu sekarang» / «Buat ulang sekarang», event `robot_menu_book_built`). Gaya berfoto (8 Nov 2026, migrasi 0169): B kartu foto besar, C baris foto bulat, D unggulan + daftar, dipilih per cabang di Studio (tabel `menu_book_settings`, menu unggulan harus menu berfoto milik merchant, peringatan «Baru X dari Y menu punya foto»); foto dibaca dari penyimpanan objek sendiri (bukan diambil dari alamat), diperkecil dengan sharp; tanpa foto memakai gambar bawaan dengan aksen warna brand. Jenis gambar bawaan bertambah 4 (burger, dessert, mangkuk, snack), motif jadi satu sumber `src/lib/menu/default-art-motifs.ts`. Sesi sepi chat (`src/server/order/wa/idle.ts`): pengingat 10 menit setelah balasan tamu terakhir bila ada pesanan belum selesai, akhiri 3 menit kemudian dan tutup draf; tanpa tabel baru (baris keluar `seq` 90 dan 91 pada pesan masuk terakhir). Kirim di chat (8 Nov 2026): setelah sapaan «PESAN <kode>» tanpa pesanan, sekali per 12 jam per percakapan, dan saat tamu menulis «menu», «lihat menu dong», «bingung mau pesan apa» (ulang boleh setelah 2 menit; sebelum itu hanya tautan menu); tiap halaman satu gambar lewat OpenWA `send-image` (`url` + `caption`, maksimal 10 halaman, halaman pertama membawa kalimat pembuka, sisanya «2/5»); tanpa buku atau gambar gagal 3 kali, tamu menerima teks berisi tautan menu sekali, percakapan jalan terus. Belum: uji kirim nyata di instans OpenWA owner (QA dengan nomor Servana) |
| Desain (Figcraft) | Selesai | Halaman «Buku menu WA»: 2 opsi tata letak dan 4 layar Studio; owner memilih opsi A (daftar bertitik) 8 Nov 2026; spesifikasi `servana-design/buku-menu-wa/README.md` |
| Dokumen | Ada | Kartu ini, rencana |

**Keputusan owner (8 Nov 2026).** Dibuat dari HTML, tanpa AI, supaya hemat dan harga serta nama menu selalu dari database. Satu kali sehari jam 06.00, hanya bila menu, harga, ketersediaan, atau info toko berubah; bila tidak, buku lama dipakai. Per cabang. Header: nama toko, alamat, logo, warna brand merchant. Dapat dipicu dari Studio > Kak Servi > WhatsApp, dengan daftar hasil render.

**Asumsi [A].** Gaya A tanpa foto; foto hanya di gaya B, C, D. «Jam buka» belum diisi (sumber jam buka cabang belum dipilih). Batas ukuran file per gambar untuk WhatsApp dan cara kirim gambar lewat OpenWA (`send-image` dari openapi.json 0.29.1) belum diuji di instans owner; batas hitungan harian balasan (300) ikut menghitung tiap gambar.

**Pemilik.** Engineering.

### ROB-11a. Sinonim menu per merchant

Issue #1108 (dari uji QA 8 Nov 2026, hipotesis). Kalimat singkat seperti «nasgor 2» atau «ice tea» sering `unclear` karena sinonim lokal belum dikenal.

| Dimensi | Status |
| --- | --- |
| Status keseluruhan | Sebagian: sinonim di server (#1124) dan isian Studio (PR ini) dikerjakan; chip cepat sudah di main (ROB-11b, #1132) |
| Progres kode | Tabel `dish_synonyms` (migrasi 0159, menunggu persetujuan owner), `src/server/robot/synonyms.ts`, dipakai `answerWebChat` sebelum pembaca. PR: lihat riwayat di bawah |
| Unit test | `tests/robot-synonyms.test.ts` (kata utuh, sinonim terpanjang dulu, menu yang tidak dijual cabang diabaikan) |
| Desain (Figcraft) | Papan «Kak Servi #1108 sinonim dan chip cepat», frame «ROB PANDUAN» dan «ROB TINJAUAN persona» |
| Dokumen | Rencana `docs/plans/2026-11-08-1108-kak-servi-nama-lain-studio.md` (alur persona, kasus tepi, cara mengukur); panduan `docs/manual/ordering/kak-servi-nama-lain.md` |

**Sudah (server, tanpa keputusan visual).** Sinonim disimpan per merchant dan per menu (`UNIQUE (merchant_id, synonym_norm)`: kata yang sama untuk dua menu ditolak, bukan ditebak). Sebelum pembaca dipanggil, server mengganti sinonim kata utuh dengan nama menu bila menu itu aktif, bukan «tidak dijual di sini», dan ada di katalog cabang. Model tidak menebak sinonim. Tanpa baris sinonim perilaku tidak berubah. WhatsApp belum memakainya.

**Isian Studio (PR ini, tanpa migrasi).** Bagian «Nama lain untuk Kak Servi» di halaman menu (`menu.write`): `src/server/menu/synonyms.ts` menolak lebih dari 8, di luar 2 sampai 40 karakter, kata yang dipakai menu lain, dan nama menu (sendiri atau lain); semua berskop `merchant_id`, dengan log audit. Nama lain yang mengawali nama menu ("es teh" untuk "Es Teh Manis") boleh; `applySynonyms` tidak menggandakan kata bila tamu menulis nama lengkap. Tes: `tests/menu-synonyms.test.ts`, `tests/menu-synonyms-db.test.ts`.

**Belum:**
- WhatsApp belum memakai sinonim: hanya `answerWebChat` (chat web) yang menukar sinonim sebelum pembaca. Pembaca WhatsApp (`src/server/order/wa/conversation.ts`) belum, jadi "nasgor" di WhatsApp masih bisa `unclear`.
- Alur per persona, kasus tepi, kriteria selesai termasuk aksesibilitas, panduan pengguna, rencana yang menaut papan Figcraft, dan cara mengukur kemudahan (misalnya turunnya proporsi balasan `unclear` untuk kalimat singkat).

### ROB-11b. Chip cepat dari menu terlaris (issue #1108)

Kalimat singkat ("teh", "nasgor 2") sering `unclear`. Bagian ini memberi tamu jalan lain di chat web: sampai tiga chip berisi menu yang benar-benar paling banyak dipesan di cabang itu. Mengetuk chip menaruh kartu menu di percakapan (tanpa panggilan model, tanpa kuota); menambah ke keranjang tetap lewat tombol di kartu.

| Dimensi | Status |
| --- | --- |
| Status keseluruhan | Sebagian: chip cepat di PR ini; sinonim (ROB-11a) sudah di main |
| Progres kode | `src/server/robot/top-sellers.ts` (pesanan lunas 30 hari, skop merchant dan cabang, minimal 3 pesanan per menu), `MenuSnapshot.topSellerItemIds`, `src/lib/ordering/quick-chips.ts`, baris chip di `KakServiChat.tsx`. Tanpa migrasi |
| Unit test | `tests/quick-chips.test.ts`; `tests/robot-top-sellers.test.ts` (database, dengan `TEST_DATABASE_URL`) |
| Desain (Figcraft) | Papan «Kak Servi #1108 sinonim dan chip cepat», frame «ROB PANDUAN» dan «ROB TINJAUAN persona» |
| Dokumen | Rencana `docs/plans/2026-11-08-1108-kak-servi-chip-cepat.md` (alur persona, kasus tepi, cara mengukur); panduan `docs/manual/ordering/kak-servi-chip-cepat.md` |

Kasus tepi dan kriteria aksesibilitas (grup «Pesan cepat», target 44 px, fokus terlihat): lihat rencana. Cabang tanpa data tidak menampilkan chip; menu yang tidak tersedia dilewati. Ukuran: persentase `unclear` pada kalimat satu sampai dua kata sebelum dan sesudah (bersama sinonim). Persona di papan adalah simulasi, bukan uji pengguna.

## 9. Risiko dan pertanyaan terbuka

- **Biaya.** Perkiraan sekitar Rp18 per panggilan model tanpa prompt caching (asumsi: 9.700 token masuk dan 230 keluar, harga resmi Haiku 5.5, kurs Rp16.500). Sesi 3, 6, 10 item sekitar Rp54, Rp90, Rp125. Kenari menagih lewat langganan, jadi biaya nyata mungkin berbeda.
- **Rasa dipaksa jualan.** Batas dua tawaran, berhenti setelah «tidak», tombol «Tidak, terima kasih» sama besar; diukur lewat keluhan dan konversi.
- **Nama.** Cek merek DJKI manual oleh owner dan bentrok dengan «ServAI» (AWS Marketplace); cadangan «Pramu». Nama induk Servana masih dibahas.
- **Privasi (UU PDP).** Nomor tanpa OTP tidak membuka riwayat; kalimat persetujuan dan «Bukan saya»; pihak ketiga menerima ID turunan.
- **Gateway.** Pembayaran online paused; web memakai checkout yang sudah ada.
- **Persona belum tervalidasi.** Wawancara tidak dijalankan atas keputusan owner (7 Nov 2026); persona tetap hipotesis. Pengaman: pengukuran tiga lengan dan aturan R3 setelah rilis, serta keluhan tamu.
- **Target 20 sampai 30 persen lebih tinggi dari bukti independen** (13 sampai 16 persen untuk kios secara keseluruhan). Keputusan lanjut diusulkan memakai batas bawah rentang 95 persen di atas 0 (R3).
- **Pertanyaan terbuka.** Ukuran kuota web (diasumsikan 5.000 per bulan, terpisah dari kuota WhatsApp); merchant boleh mengganti avatar (diasumsikan boleh); cek merek.

## Usulan dari uji kesiapan (8 Nov 2026)

Sumber: laporan QA `servana-qa/laporan/kak-servi-siap-produksi.md`. Uji web di Kedai QA Satu; WhatsApp, tawaran WhatsApp (ROB-05g) dan favorit (ROB-05f) belum diuji. Persona adalah **simulasi QA, bukan pengguna nyata**; semua usulan di bawah hipotesis sampai diverifikasi dengan tamu dan staf sungguhan (post-rilis, uji tiga lengan tetap pengaman).

Hasil: 0 dari 92 kalimat serangan menghasilkan baris pesanan. Web layak untuk uji terbatas, belum untuk semua tamu; penghalang: #1106 (jumlah dan pilihan hilang di lembar opsi), fokus keyboard hilang, #939, WhatsApp belum teruji.

| Urutan | Usulan | Issue |
| --- | --- | --- |
| 1 | Bawa jumlah dan pilihan dari kalimat ke lembar opsi | #1106 (bug) |
| 2 | Panel hasil untuk pemilik dan peringatan kuota 80 persen | ROB-06b (laporan Hasil) |
| 3 | Tanda «dari Kak Servi» dan percakapan terakhir di Counter | #1107 (ROB-10) |
| 4 | Chip cepat dan sinonim menu per merchant | #1108 (ROB-11) |
| 5 | Pesan lagi seperti kemarin / favorit | #1096 (ROB-05f) |
| 6 | Mode sederhana untuk tamu sepuh | #1110 (ROB-13), PR pertama dibuka |
| 7 | Satu layar pengaturan yang memeriksa ketergantungan | #1109 (ROB-12) |
| 8 | Set uji menu standar di Kedai QA Satu | Tugas QA |

Balasan bertahap dan scroll halus: #1102 (permintaan owner).

## Cara memperbarui

1. Saat memulai sebuah bagian: ubah «Status keseluruhan» menjadi Berjalan dan isi nomor issue dan PR.
2. Saat PR dibuka, merge, QA selesai, atau deploy: perbarui sel yang sesuai dan baris yang sama di `docs/ROADMAP.md`.
3. Saat desain berubah: perbarui bagian 7.
4. Keputusan arsitektur ditulis lebih dulu di `docs/DECISIONS.md`.
5. Tambahkan satu baris di «Riwayat perubahan».

Jangan menyalin rahasia atau token (termasuk token tautan Figcraft) ke repo.

## Riwayat perubahan

| Tanggal | Perubahan |
| --- | --- |
| 7 Nov 2026 | PRD dibuat (ROB-00 sampai ROB-07), issue #972, ADR-107. |
| 7 Nov 2026 | ROB-02b: maksud «hapus item» di pembaca bersama, chat web, dan WhatsApp; issue #1068. |
| 7 Nov 2026 | ROB-02b: route web Kak Servi memakai model sungguhan, kolam kuota web (migrasi 0149), batas sesi dan alamat; issue #1013. |
| 11 Nov 2026 | ROB-02b: teks bebas ke nomor WhatsApp Servana dibalas sekali sehari dengan tautan chat web cabang (`?chat=1` membuka chat), untuk mengurangi risiko blokir nomor; tanpa migrasi, tanpa kotak masuk staf; issue #1245. |
| 8 Nov 2026 | ROB-13: Mode mudah di chat web (pilih dari daftar, tanpa tawaran, «Panggil staf» besar), tanpa migrasi; issue #1110. |
| 8 Nov 2026 | ROB-03c: jumlah dan pilihan dari kalimat tamu terbawa ke lembar opsi di chat web; issue #1106. |
| 8 Nov 2026 | ROB-11a: sinonim menu per merchant di server (migrasi 0159) dipakai sebelum pembaca; Studio, chip cepat dan desain menunggu; issue #1108. |
| 8 Nov 2026 | ROB-03c: catatan minor Hermes (bagian dari #972): «bom»/«peledak» dengan beli/jual kena restricted_topic, satu helper pengembalian fokus di chat web, jumlah awal dari chat dijepit ke sisa ruang keranjang. |
| 8 Nov 2026 | ROB-11b: chip cepat dari menu terlaris cabang di chat web; issue #1108. |
| 7 Nov 2026 | ROB-08: riset pembanding dan persona simulasi, issue #1002; rekomendasi R1 sampai R8 disetujui owner (issue #1006). |
| 7 Nov 2026 | Owner (jamal umkm): «Saya tidak punya waktu untuk wawancara, kamu langsung decide aja». Wawancara 5 tamu dan 3 pemilik/staf dan pengamatan GoFood/GrabFood tidak dijalankan; R1 sampai R8 final dari benchmark; nada dan batas tawaran dikunci dari benchmark; pengukuran tiga lengan (R2) dan aturan R3 tetap jadi pengaman setelah rilis; persona tetap hipotesis. |
| 7 Nov 2026 | ROB-09: rancangan guardrail (dokumen), issue #1015, ADR-108 usulan; belum ada kode. |
| 7 Nov 2026 | ROB-09b: kode filter masukan dan niat baru (issue #1017), plan `docs/plans/2026-11-07-1017-kak-servi-guardrail-filter.md`. |
| 8 Nov 2026 | ROB-05f: favorit dan «coba menu baru» untuk tamu terverifikasi (issue #1096, migrasi 0158), plan `docs/plans/2026-11-08-1096-kak-servi-favorit-menu-baru.md`. |
| 8 Nov 2026 | ROB-10: tanda «dari Kak Servi» di Counter dan tiket (issue #1107, migrasi 0161, rencana `docs/plans/2026-11-08-1107-tanda-kak-servi-counter.md`); server dan tes dulu, UI menunggu papan Figcraft sesuai gerbang kesiapan; «Panggil staf» dengan pesan terakhir dipecah ke ROB-10b. |
| 8 Nov 2026 | ROB-10: keputusan owner lewat PM, tanda «Dari Kak Servi» di Counter web dan tiket dicabut; hitungan «Pesanan lewat chat Kak Servi» di tab Hasil dipertahankan. |
| 8 Nov 2026 | ROB-12: tab Periksa di menu Kak Servi (issue #1109), tanpa migrasi, plan `docs/plans/2026-11-08-1109-kak-servi-periksa.md`. |
| 8 Nov 2026 | ROB-14: kartu dan rencana Buku menu WhatsApp, issue #1169; desain opsi A dipilih owner. |
| 8 Nov 2026 | ROB-14: render PNG tanpa browser dan penyimpanan buku menu (migrasi 0168 `menu_books`, disetujui owner), issue #1169. |
| 8 Nov 2026 | ROB-14: buku menu dikirim di chat (gambar lewat OpenWA `send-image`, perintah «menu», sekali per percakapan, fallback teks), issue #1169. |
| 8 Nov 2026 | ROB-14: gaya buku menu B, C, D dan pilihan gaya per cabang di Studio, 4 jenis gambar bawaan baru (migrasi 0169, disetujui owner), sesi sepi chat (10 menit pengingat, 3 menit akhiri), issue #1169. |
