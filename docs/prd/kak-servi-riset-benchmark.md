# Kak Servi: riset praktik terbaik, pembanding, dan wawancara persona simulasi

*7 November 2026. PM ordering. Kartu ROB-08, issue #1002. Dokumen riset: tidak ada kode dan tidak ada perubahan keputusan arsitektur. Induk: `servana-robot.md`; pertanyaan kustomisasi: `kak-servi-kustomisasi-web.md` bagian 8.*

## 1. Kesimpulan

1. **Tidak ada bukti independen bahwa asisten chat menaikkan nilai pesanan di restoran.** Angka yang beredar (15 sampai 38 persen) datang dari vendor, tanpa metode. Satu-satunya data yang bisa dibaca metodenya adalah observasi kios versus kasir: 13 sampai 16 persen lebih tinggi di kios, dengan sebab yang diduga bukan «kecerdasan» tawaran tetapi tamu yang tidak merasa dinilai orang lain. Satu studi lapangan lain justru menemukan kasir menjual lebih banyak daripada kios. Pembagian acak di ROB-06 tetap satu-satunya cara mengetahui efek Kak Servi.
2. **Target 20 sampai 30 persen berada di atas semua angka yang bisa dipertanggungjawabkan.** Tetap boleh jadi target uji (keputusan owner), tetapi keputusan lanjut atau berhenti sebaiknya memakai aturan yang tidak bergantung pada angka itu (rekomendasi R3).
3. **Kak Servi sudah sejalan dengan praktik yang terdokumentasi** pada lima hal: memperkenalkan diri sebagai AI, serah-terima ke staf, harga dan menu dari server, satu tawaran per giliran, dan personalisasi hanya dengan nomor terverifikasi.
4. **Celah terbesar ada tiga:** jalan keluar ke manusia belum dijamin tampil di setiap layar chat (R1); pembanding uji belum memisahkan efek chat dari efek «memesan sendiri» dan dari saran tambahan statis yang sudah ada (R2); belum ada cara tamu bilang «tawaran ini tidak pas» (R4).
5. **Wawancara dengan orang sungguhan tidak bisa saya lakukan.** Bagian 5 memuat persona simulasi dengan label jelas, dan bagian 6 menyebut yang tetap butuh manusia dalam bentuk paling kecil.

## 2. Metode dan batas

Pencarian web (7 Nov 2026) pada sumber publik: studi akademik, berita, halaman vendor, survei konsumen. Setiap angka di bawah memakai tanda keyakinan:

- **[Dibaca]** halaman sumber dibaca langsung.
- **[Ringkasan]** hanya dari ringkasan hasil pencarian; belum dibuka halamannya.
- **[Vendor]** sumber punya kepentingan menjual produk; anggap batas atas.

Yang tidak dilakukan: tidak membuka aplikasi GoFood, GrabFood, Kopi Kenangan, Starbucks, atau Domino's Indonesia (butuh perangkat dan akun, lihat R6); tidak mengutip percakapan nyata; tidak ada responden manusia.

## 3. Pembanding

| Produk atau sumber | Yang terdokumentasi | Bukti | Pelajaran untuk Kak Servi |
| --- | --- | --- | --- |
| **Domino's «Dom»** (asisten pesan, web dan telepon) | Memandu pemesanan dan menawarkan topping atau pelengkap tambahan. Diperluas ke pesanan telepon. | Tidak ada angka independen; satu angka tiket rata-rata dari pemasaran vendor telepon. [Ringkasan, Vendor] | Pelengkap setelah menu utama adalah pola lazim. Tidak ada alasan memakai angka Dom sebagai target. |
| **McDonald's, uji AI drive-thru (IBM)** | Dihentikan Juli 2024 setelah uji di 100+ gerai. Laporan media: salah memahami aksen, item dilipatgandakan, item salah masuk. McDonald's tidak menyebut alasan resmi. | [Ringkasan] | Kesalahan mencatat merusak kepercayaan lebih cepat daripada tawaran menaikkan nilai. Kak Servi sudah menjaga ini: pembaca hanya memberi usulan, server memeriksa menu, jumlah, dan harga, tamu menekan konfirmasi (BENAR/GANTI). Pertahankan, dan masukkan kasus «jumlah dilipatgandakan» ke set evaluasi. |
| **Starbucks «Deep Brew»** | Personalisasi dari riwayat, cuaca, jam. | Klaim kenaikan 14 persen nilai pesanan berasal dari artikel sekunder tanpa sumber primer. [Ringkasan] | Personalisasi berbasis riwayat dipakai pemimpin pasar, tetapi di aplikasi dengan akun. Sejalan dengan aturan kita: riwayat hanya setelah OTP. |
| **GoFood, GrabFood, Kopi Kenangan** | Tidak ditemukan dokumen fitur «sering dipesan bersama». Terlihat tidak langsung: topping Rp6.000 (2022), paket berbagi 2 sampai 5 cup, promo beli 4 cup, rekomendasi menu favorit berbasis AI di GrabFood (2019). | [Ringkasan] artikel promo, bukan dokumentasi. | Tawaran murah di dekat menu utama (topping, paket) adalah kebiasaan yang sudah dikenal tamu Indonesia. Ini mendukung «paket hemat» dan «pelengkap murah» di ROB-05. Cara kerjanya belum diketahui; butuh pengamatan manual (R6). |
| **Vendor chatbot WhatsApp restoran** (Edesy, Hostie, ManyChat dan lain-lain) | Tawaran combo dan pertanyaan «mau ditambah?». Edesy: penerimaan combo 15 persen (staf) menjadi 38 persen (AI), satu kutipan pelanggan tanpa nama dan tanpa metode. Hostie (suara): skrip berbentuk pertanyaan 35 persen diterima, skrip lain 23 sampai 31 persen. | [Vendor] | Bentuk pertanyaan lebih baik daripada pernyataan, sejalan dengan «tanya jumlah orang» dan kartu tawaran Kak Servi. Angkanya bukan target. Ulasan 2026 dari Duck-hub: ROI per restoran hampir tidak terukur secara independen. |
| **Kios versus kasir** (Univ. Hamburg; data 20 gerai satu jaringan cepat saji) | Pengeluaran di kios 14 dan 16 persen lebih tinggi pada dua studi; estimasi 13 persen setelah memperhitungkan pemilihan sendiri (makalah 2019). Penjelasan: tamu merasa kurang diamati dan dinilai, ditambah dorongan pelengkap kios. Pesanan kios juga 32 persen lebih banyak gula. | [Dibaca] siaran Univ. Hamburg; jumlah transaksi tidak disebut; satu jaringan. Observasi, bukan acak. | Web QR adalah «kios pribadi». Sebagian kenaikan mungkin datang dari memesan sendiri, bukan dari Kak Servi. Pembanding uji harus menangkap ini (R2). |
| **Kios versus kasir, studi lapangan 2×2** (JHTT, restoran cepat saji) | Pengalaman kios lebih baik, tetapi kasir menghasilkan pendapatan lebih besar, terutama saat ramai. Studi Temple (skenario daring): antrean di belakang kios menekan tamu sehingga memesan lebih sedikit. | [Ringkasan] | Konsisten dengan catatan di PRD: «pesan tanpa orang yang bertanya» tidak otomatis menjual lebih. Ditambah: tamu yang merasa diburu memesan lebih sedikit; chat web tidak boleh menambah tekanan waktu. |
| **Survei konsumen Indonesia** (Twilio SOCER 2025, 18 negara, 7.600+ konsumen; sampel Indonesia tidak disebut) | 67 persen memilih bicara dengan manusia bila AI gagal; konsumen ingin diberi tahu bahwa mereka berbicara dengan AI (angka tidak disebut); 88 persen ingin interaksi AI terasa alami; 55 persen tidak yakin merek memakai data untuk keuntungan mereka; 39 persen mengaku lelah dengan AI. | [Dibaca] artikel Gizmologi 27 Jun 2025, [Vendor] (Twilio menjual platform komunikasi). | Mendukung tiga keputusan yang sudah ada: label «asisten AI», serah-terima ke staf, riwayat hanya dengan OTP. Juga alasan R1. |
| **SleekFlow, survei tiga negara** | 42,5 persen responden Indonesia menjawab «tergantung situasi» soal AI atau manusia; 75 persen di whitepaper menganggap AI pendukung, bukan pengganti manusia. | [Ringkasan, Vendor] | Sama: AI untuk hal sederhana dan cepat, manusia sebagai cadangan. |
| **Penelitian kepercayaan chat** (EMAC 2025) | Agen manusia membangkitkan kepercayaan dan niat beli lebih tinggi daripada chatbot AI. Taktik harga paling efektif, dengan peringatan bahwa taktik tekanan tidak boleh terasa memanipulasi. | [Ringkasan] | Alasan kita tidak memakai kelangkaan palsu atau «bukti sosial» yang tidak benar. |
| **Kelelahan tawaran berulang** | Tidak ditemukan studi yang mengukur kejenuhan atas tawaran berulang dari chatbot. | Celah bukti. | Batas «maksimal 2 per percakapan» di ADR-107 adalah asumsi. Ukur (R4). |

## 4. Kak Servi dibanding praktik yang ditemukan

### Yang sama

- Memperkenalkan diri sebagai asisten AI; kata «robot» tidak tampil (Twilio: tamu ingin tahu mereka berbicara dengan AI).
- Serah-terima ke staf (STAF) dan alergi ke staf (67 persen memilih manusia saat AI gagal).
- Harga, stok, dan aturan pilihan dari server, bukan dari model (pelajaran McDonald's).
- Pelengkap sebelum naik kelas, tawaran berbentuk pertanyaan, tidak di langkah bayar.
- Riwayat dan «menu favorit» hanya untuk nomor terverifikasi (55 persen ragu pada pemakaian data).

### Yang beda, dan alasannya

- **Web chat tidak mengonfirmasi atau membayar.** Tidak ada pembanding yang dicatat; pilihan owner, mengurangi risiko salah catat.
- **Teks tawaran dari templat tetap dulu (ADR-107).** Vendor menjual kalimat bebas dari model; kita menunda sampai ada data. Ini lebih lambat tetapi dapat diperiksa.
- **Pembagian acak dengan pembanding permanen 10 persen.** Hampir tidak ada pembanding yang melakukannya; itu sebabnya angka mereka tidak bisa dipakai.
- **Nama dan avatar dapat diganti merchant; label «asisten AI» tetap.**

### Celah

| # | Celah | Bukti | Rekomendasi |
| --- | --- | --- | --- |
| C1 | «Panggil staf» disebut hanya saat kuota habis (PRD bagian 4). Tamu yang bingung di tengah percakapan tidak punya jalan keluar yang selalu terlihat. | Twilio 67 persen. | R1 |
| C2 | Pembanding «tanpa chat» mencampur efek memesan sendiri, efek saran tambahan di menu, dan efek chat. Studi Hamburg menunjukkan efek pertama bisa sebesar 13 sampai 16 persen sendiri. | Hamburg, JHTT. | R2 |
| C3 | Target 20 sampai 30 persen lebih tinggi dari semua angka observasi independen (13 sampai 16 persen, untuk kios secara keseluruhan). | Bagian 3. | R3 |
| C4 | Tamu tidak bisa memberi sinyal «tawaran ini tidak pas». Keluhan hanya terukur lewat BERHENTI dan konversi, yang terlambat dan kasar. | Tidak ada studi kejenuhan. | R4 |
| C5 | Tawaran tidak menjelaskan alasannya. Log menyimpan alasan, tetapi tamu tidak melihatnya. | Firstline dan Edesy (dikutip di `persona-wawancara.md`): jelaskan nilainya. | R5 |
| C6 | Cara kerja saran di aplikasi lokal (GoFood, GrabFood, Kopi Kenangan) belum diamati. | Bagian 3, baris GoFood. | R6 |
| C7 | Pesanan kios lebih tinggi gula dan lemak trans. Kak Servi memberi merchant pengendali kategori yang tidak ditawarkan, tetapi tidak ada panduan. | Hamburg. | Catatan, tanpa perubahan kode: tambahkan satu kalimat panduan di tab Aturan tawaran bahwa merchant memutuskan kategori yang tidak ditawarkan (mis. minuman manis untuk anak). |

## 5. Wawancara persona simulasi

> **Ini simulasi, bukan wawancara.** Tidak ada orang yang ditanya. Setiap baris adalah hipotesis yang disusun dari bukti di bagian 3 dan dari persona hipotesis di `persona-wawancara.md`. Tidak ada kutipan; tidak boleh dikutip sebagai «tamu mengatakan». Kolom «Dasar» menyebut bukti; bila kosong, itu tebakan PM. Keyakinan: **Sedang** = ada bukti tidak langsung; **Rendah** = tebakan.

Pertanyaan diambil dari panduan: tawaran mana diterima (A murah, B pelengkap, C naik kelas), berapa tawaran sebelum terasa dipaksa, sapaan, nama, ingat pesanan lama, dan bila asisten salah.

| Persona | Hipotesis jawaban | Dasar | Keyakinan |
| --- | --- | --- | --- |
| **Sinta**, mahasiswa hemat | Menerima A (murah, dekat menu utama) dan paket; menolak C. Terganggu bila harga tidak terlihat sebelum menerima. | Topping Rp6.000 dan paket berbagi sudah lazim (bagian 3). Kartu tawaran harus memuat harga dari menu. | Sedang |
| **Andre**, buru-buru | Tidak peduli sapaan; ingin satu ketukan «Seperti biasa». Satu tawaran diabaikan, dua dihitung gangguan. | Temple: tekanan waktu mengurangi pesanan. «Pesan ulang» butuh riwayat, jadi hanya setelah OTP. | Rendah |
| **Bu Tini**, rombongan | Memakai chat untuk jumlah besar; alergi anak ditanyakan ke staf, bukan ke asisten. Pilihan berbeda per porsi lambat. | Celah G6 di `kak-servi-kustomisasi-web.md`; 67 persen ingin manusia saat AI gagal. | Rendah |
| **Mark**, turis | Chat Inggris diterima asal nama menu tidak berubah. Ingin «apa yang khas». | Nama menu mengikuti bahasa merchant. Kak Servi tidak boleh mengarang rekomendasi «khas» di luar data toko. | Rendah |
| **Pak Hadi**, senior | Lebih nyaman memanggil staf daripada mengetik. Tombol besar. Dua lapisan dialog membingungkan. | Penelusuran G4. Tidak ada data usia di sumber. | Rendah |
| **Bu Rani**, pemilik | Mau mematikan tawaran per kategori dan melihat «berapa tamu yang menerima». Takut citra «jualan terus». Akan menanyakan biaya per bulan. | Kontrol sudah di ROB-01 dan laporan Hasil di ROB-06. Biaya: Rp18 per panggilan (asumsi). | Sedang |
| **Dimas**, kasir | Terima asisten selama salah catat mudah dikoreksi dan staf melihat siapa yang memesan lewat chat. Takut tamu marah karena asisten. | McDonald's menghentikan uji karena salah catat. Struk menandai kanal pesanan belum diperiksa. | Sedang |

**Tiga pertanyaan kustomisasi (bagian 8 `kak-servi-kustomisasi-web.md`), jawaban hipotesis:**

1. «Tunjukkan cara memesan mie level pedas dan telur.» Hipotesis: tamu menekan «Pilih», menemukan lembar, dan berhasil; kesulitan terbesar pada tamu yang tidak menyadari lembar adalah bagian dari chat. Diuji lewat event `order.kak_servi_sheet`. Keyakinan: Rendah.
2. «Setelah memilih, apa yang Kakak yakini sudah masuk keranjang?» Hipotesis: ringkasan satu baris di chat (ROB-03b) menjawab ini; tamu yang tidak membaca ringkasan mengandalkan hitungan keranjang. Keyakinan: Rendah.
3. «Lima porsi dengan pilihan berbeda, apa yang Kakak lakukan?» Hipotesis: memakai «Tambah satu lagi dengan pilihan lain» bila terlihat; bila tidak, kembali ke menu. Keyakinan: Rendah.

**Yang diubah oleh simulasi ini pada rencana:** tidak ada keputusan yang diubah. Dua hal naik prioritas karena muncul di banyak persona dan didukung bukti tidak langsung: jalan keluar ke manusia yang selalu terlihat (R1), dan harga serta alasan di kartu tawaran (R5).

## 6. Yang tetap butuh manusia

Bagian 5 tidak boleh dikutip sebagai temuan tamu. Paket di bawah tidak dijalankan atas keputusan owner (7 Nov 2026); nada dan batas tawaran dikunci dari benchmark. Paket terkecil yang tersedia bila owner mengubah keputusan:

| Apa | Siapa | Ukuran | Keluaran |
| --- | --- | --- | --- |
| 5 tamu, 10 menit, panduan `persona-wawancara.md` bagian 5 dengan 3 pertanyaan kustomisasi, tamu mencoba prototipe web yang sama dengan Figcraft atau tombol mengambang di Kedai QA Satu | Owner atau staf Nostro; tanpa kuota model | Catat: apa yang diketuk pertama, kapan bingung, kata «dipaksa» atau tidak | Satu halaman temuan per tamu, tanpa nama |
| 3 pemilik atau staf, 15 menit | Owner | Pertanyaan bagian 5 panduan | Batas jumlah tawaran, kategori terlarang |
| Pengamatan aplikasi lokal (R6) | Siapa pun dengan akun | 1 jam, tangkapan layar | Tabel pembanding nyata |
| Eksperimen sungguhan | Sistem (ROB-06) | Sekitar 250 pesanan per kelompok untuk kenaikan 20 persen | Satu-satunya bukti efek |

Wawancara tidak menggantikan eksperimen, dan eksperimen tidak menggantikan wawancara: eksperimen mengukur apakah nilai naik, wawancara menjelaskan mengapa tamu terganggu.

## 7. Rekomendasi

| ID | Rekomendasi | Alasan | Biaya | Kartu | Desain? |
| --- | --- | --- | --- | --- | --- |
| R1 | Tombol «Panggil staf» di kepala lembar chat, **hanya bila tamu punya nomor meja** (keputusan owner 7 Nov 2026: tanpa nomor meja staf tidak tahu ke mana harus berjalan). Tanpa nomor meja (takeaway, e-menu), tombol tidak tampil; jalan keluar tamu adalah «Pilih di menu» dan checkout biasa, dan kuota habis tidak menawarkan «Panggil staf». Web memakai panggilan pelayan meja yang sudah ada (`call_waiter`, #1011); WhatsApp memakai jalur STAF. **Dapat dihidupkan dan dimatikan dari Studio** (keputusan owner 7 Nov 2026): saklar «Panggil staf» di menu Kak Servi, per cabang; mati berarti tombol tidak tampil walau ada nomor meja. Bawaan: menyala (keputusan owner 7 Nov 2026); tombol tetap hanya muncul bila ada nomor meja, dan merchant yang belum siap menanggapi mematikannya di Studio. | C1 | Kecil | ROB-03 | Ya |
| R2 | Pembanding uji jadi tiga lengan: (a) menu QR tanpa chat dan tanpa saran tambahan, (b) menu QR dengan saran tambahan statis yang sudah ada (periksa dulu apakah tampil ke tamu), (c) dengan Kak Servi. Menghitung efek chat terhadap (b), bukan hanya terhadap (a). | C2 | Sedang: pengacakan sudah dirancang di ROB-06, tambah satu lengan | ROB-06 | Tidak |
| R3 | Aturan keputusan, ditulis sebelum data: lanjut bila batas bawah rentang 95 persen kenaikan nilai per pesanan lebih dari 0 terhadap lengan (b) dan konversi tidak turun lebih dari 2 poin. 20 sampai 30 persen tetap target, tidak jadi syarat. Acuan wajar: 13 sampai 16 persen (observasi kios). | C3 | Dokumen | ROB-06 | Tidak |
| R4 | Tombol kecil «Tawaran ini tidak pas» di kartu tawaran; mencatat jenis tawaran, tanpa teks tamu; menghentikan tawaran sejenis di sesi itu. Menjadi ukuran kejenuhan. | C4 | Sedang | ROB-05 | Ya |
| R5 | Satu baris alasan di kartu tawaran, hanya dari data yang benar: «Sering dipesan bareng di sini» bila memang ada di data toko; selain itu tanpa alasan. Tidak ada «bukti sosial» yang tidak bisa diperiksa. | C5 | Kecil | ROB-05 | Ya |
| R6 | Pengamatan 1 jam aplikasi GoFood, GrabFood, Kopi Kenangan, Starbucks dan Domino's Indonesia: kapan dan di mana saran muncul, berapa banyak, harga tampil atau tidak. Tangkapan layar ke `/mnt/project-files/servana-robot/pembanding/`. | C6 | Kecil, perlu manusia | ROB-08 | Tidak |
| R7 | Panduan satu kalimat tentang kategori terlarang di tab Aturan tawaran. | C7 | Kecil | ROB-01 | Tidak |
| R8 | Tambahkan ke set evaluasi 40 kalimat: kuantitas dilipatgandakan, item yang tidak ada, «itu saja» setelah tawaran. | McDonald's | Kecil | ROB-02 | Tidak |

Urutan yang disarankan: R3 sekarang (dokumen, tanpa kode); R6 (pengamatan) dibatalkan owner 7 Nov 2026; R1, R4, R5 dirancang Desain sebelum ROB-05; R2 dan R8 masuk rencana teknis ROB-06 dan ROB-02.

### Keputusan owner

7 Nov 2026 (issue #1006): «Ya oke gass ambil semua rekomendasi mu». R1 sampai R8 disetujui. Pengerjaan:

| ID | Dikerjakan di | Syarat |
| --- | --- | --- |
| R1 | ROB-03 (tombol) dan ROB-01 (saklar Studio per cabang, migrasi baru), PR kecil | Hanya dengan nomor meja dan saklar Studio menyala (owner, 7 Nov 2026). Frame «ROB USULAN» perlu varian tanpa tombol untuk tamu tanpa meja. Bagaimana jawaban STAF di WhatsApp dan di takeaway menolong tamu: terbuka |
| R2, R3 | Rencana teknis ROB-06; R3 ditulis dan disetujui sebelum data pertama masuk | Cek dulu apakah saran tambahan statis tampil ke tamu |
| R4, R5 | ROB-05 | Frame «ROB USULAN» |
| R6 | Pengamatan manual aplikasi lokal | Perlu manusia dengan akun; belum ada yang ditunjuk |
| R7 | ROB-01, satu kalimat di tab Aturan tawaran | - |
| R8 | ROB-02, set evaluasi 40 kalimat | - |

Belum dikerjakan: tidak ada kode yang dibuat dari dokumen ini.

Keputusan owner 7 Nov 2026: «Saya tidak punya waktu untuk wawancara, kamu langsung decide aja». Wawancara (bagian 6) dan pengamatan R6 tidak dijalankan; nada dan batas tawaran dikunci dari benchmark. Pengukuran tiga lengan (R2) dan aturan R3 menjadi pengaman setelah rilis. Persona tetap hipotesis.

## 8. Pertanyaan terbuka

- Apakah saran tambahan statis sudah tampil ke tamu di QR order (R2)? Perlu dicek di kode dan prod oleh engineering; dokumen ini tidak memeriksanya.
- Apakah «Tawaran ini tidak pas» (R4) boleh menghentikan tawaran sejenis di sesi itu? Asumsi PM: ya, dan ikut disetujui bersama R4.

## Sumber

- Univ. Hamburg, «Human or machine, who do customers order more from?»: https://www.uni-hamburg.de/en/newsroom/forschung/2023/0816-fv-24-bwl-marketing.html
- Widdecke dan Gedenk, makalah EMAC 2019 (13 persen setelah koreksi pemilihan sendiri): https://proceedings.emac-online.org/pdfs/A2019-9593.pdf
- Kios versus kasir, JHTT: https://www.sciencegate.app/document/10.1108/jhtt-03-2020-0065
- Restaurant Business, tekanan antrean di kios: https://www.restaurantbusinessonline.com/technology/long-lines-kiosks-can-stress-customers-study-finds
- Twilio SOCER 2025 lewat Gizmologi: https://gizmologi.id/news/survei-twilio-ai-dorong-pertumbuhan-bisnis/amp/
- SleekFlow, survei regional: https://sleekflow.io/id-id/blog/survei-regional-apakah-ai-menggantikan-manusia
- McDonald's mengakhiri uji AI drive-thru: https://www.pymnts.com/artificial-intelligence-2/2024/mcdonalds-stops-drive-thru-ai-chatbot-tests-for-now-as-voice-economy-grows
- Domino's Dom: https://www.chainstoreage.com/technology/pizza-chains-virtual-ordering-assistant-takes-new-task
- Starbucks Deep Brew (sekunder): https://www.growthhq.io/our-thinking/how-starbucks-deep-brew-ai-drives-23-customer-engagement-in-asia-pacific-case-studies-from-indonesia-china-and-beyond
- Edesy (vendor): https://edesy.in/restaurant-order-bot/features/upselling
- Hostie (vendor, suara): https://hostie.ai/resources/voice-ai-upselling-restaurant-ticket-value-90-day-data-analysis
- Duck-hub, ulasan statistik pemesanan WhatsApp 2026: https://www.duck-hub.com/blog/whatsapp-ordering-statistics
- Kepercayaan dan taktik harga di chat, EMAC 2025: https://proceedings.emac-online.org/pdfs/A2025-126223.pdf
- Orami, harga topping Kopi Kenangan: https://www.orami.co.id/magazine/menu-kopi-kenangan

Semua tautan dibuka lewat pencarian pada 7 Nov 2026; hanya dua (Hamburg dan Gizmologi) dibaca langsung.
