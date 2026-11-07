# Kak Servi di web: pilihan wajib dan kustomisasi berjenjang

Rekomendasi untuk ROB-03 (tombol dan chat di QR order, PRD `servana-robot.md`). Status: **disetujui owner 7 Nov 2026 ("setuju kerjakan"); dikerjakan sebagai ROB-03b, issue #986.** Pertanyaan 2 sampai 4 di bagian 7 belum dijawab satu per satu; yang dikerjakan mengikuti rekomendasi dokumen dan ditandai sebagai asumsi di bagian 10. Desain: Figcraft, file «Refactor UI Order» (papan «Kustomisasi tingkat 1-2 dan 3-5» dan 20 frame «ROB»), tautan di `/mnt/project-files/servana-design/figcraft-tautan.md`. Bagian 6 memuat tiga frame baru yang masih harus dibuat Desain.

## 1. Pertanyaan

Item dengan pilihan wajib (ukuran, level pedas, isi paket) tidak bisa masuk keranjang tanpa pilihan. Menu kita mengizinkan sampai 5 tingkat. Bagaimana pilihan itu muncul di dalam chat Kak Servi web supaya tamu mudah memilih, dan seberapa mudah untuk tiap persona?

## 2. Yang sudah ada (diperiksa di kode)

- Lembar kustomisasi v2 (`CustomizationV2.tsx`, `customization-v2.ts`): tingkat 1 dan 2 berupa lipatan, tingkat 3 sebaris, tingkat 4 dan 5 berupa langkah («Langkah 2 dari 3», tombol kembali, jejak nama). Lencana «Wajib / Selesai / Opsional», hitungan «dipilih n dari m», pesan galat di grup, fokus loncat ke grup yang kurang (`firstShortfall`). Server memeriksa ulang semua tingkat (`buildOrderLines`).
- Chat web (PR #982, merged 7 Nov 2026): kartu menu dari pencocokan nama; dish dengan pilihan wajib membuka `ItemSheet` di atas chat dan **belum menambah apa pun** sampai tamu menekan Tambah di lembar itu. Jawaban masih contoh, tanpa model.

Celah yang terlihat di #982 sebelum ROB-03b (dari kode, bukan dari tebakan):

| # | Celah | Akibat |
| --- | --- | --- |
| G1 | Setelah lembar ditutup dengan Tambah, chat tidak menulis apa-apa; hanya hitungan keranjang berubah. | Tamu tidak melihat pilihannya terkonfirmasi di percakapan; ragu apakah «Level 3» tadi tercatat. |
| G2 | Kartu menu memakai harga dasar (`priceRupiah`) dan tombol «Pilih», tanpa petunjuk bahwa ada pilihan wajib atau tambahan harga. | Kejutan harga di lembar; tamu hemat merasa dijebak. |
| G3 | Balasan Kak Servi selalu «Atur jumlahnya di bawah», juga untuk item yang butuh pilihan. | Petunjuk salah; tamu mencari stepper yang tidak ada. |
| G4 | Dua dialog bertumpuk (chat, lembar), dan tiga bila langkah tingkat 4 atau 5 terbuka. Tombol kembali dan Escape menutup lapisan paling atas saja. | Tamu non-teknis bisa tersesat; belum ada tes di perangkat nyata. |
| G5 | Kata tamu di chat («large», «level 3») diabaikan. | Bila nanti model ikut (ROB-02), tamu harus mengulang di lembar. |
| G6 | Satu dish dipesan beberapa porsi dengan pilihan berbeda belum punya alur. | Rombongan memesan lima porsi tiga pedas dua tidak: harus buka lembar lima kali tanpa petunjuk. |

## 3. Tiga pola yang diuji

**A. Lembar saja (keadaan #982).** Kartu menu → «Pilih» → lembar kustomisasi → Tambah → kembali ke chat.

**B. Chat penuh.** Kak Servi menanyakan tiap grup lewat tombol cepat di chat («Ukuran apa, Kak? [Reguler] [Besar]»), lalu grup di bawah pilihan itu, sampai selesai. Tidak ada lembar.

**C. Hibrid (rekomendasi).** Lembar yang sama dengan menu (satu sumber aturan), ditambah lima perbaikan di bagian 5: kartu menu yang jujur, ringkasan pilihan di chat setelah Tambah, bilah «Kurang n pilihan» yang bisa diketuk, default hanya dari merchant, dan «Tambah porsi lain dengan pilihan berbeda».

Alasan B ditolak sebagai bawaan: aturan min/maks, tingkat, harga dan stok sudah dihitung di lembar dan server. B harus mengulangnya di chat atau meminta server membuat pertanyaan per grup. Dua tempat yang bisa berbeda itu melanggar prinsip «Kak Servi tidak memegang fakta» (ADR-090, ADR-107), dan tiap tingkat menambah satu putaran balasan (waktu dan, setelah ROB-02, biaya model).

## 4. Hasil uji per persona

**Metode dan batas.** Ini **bukan** uji dengan orang sungguhan. Saya tidak bisa mewawancarai atau mengamati tamu dari sesi ini. Yang dilakukan: penelusuran kognitif (cognitive walkthrough) oleh satu peneliti terhadap kode #982 dan lembar v2, memakai persona hipotesis dari `/mnt/project-files/servana-robot/persona-wawancara.md` (juga belum divalidasi). Nilai «Mudah / Sedang / Sulit» adalah penilaian saya, bukan pengukuran. Dipakai untuk memilih pola yang layak diuji sungguhan di Nostro, bukan untuk menyatakan pola mana yang terbukti.

Skenario: S1 satu grup wajib (ukuran); S2 tiga tingkat (paket: minuman → ukuran → es); S3 lima tingkat (jarang); S4 tamu lupa satu pilihan wajib.

| Persona | A. Lembar saja | B. Chat penuh | C. Hibrid |
| --- | --- | --- | --- |
| **Andre**, buru-buru | S1 Mudah (Pilih, ketuk ukuran, Tambah). S2 Sedang: lipatan tingkat 2 harus dibuka dan digulir. | S1 Sedang, S2 Sulit: tiga putaran balasan. | S1 Mudah, S2 Mudah bila merchant mengisi default; bilah «Kurang n» menghemat gulir. |
| **Sinta**, hemat | Sedang: harga di kartu hanya dasar (G2), tambahan harga baru terlihat di lembar. | Sedang: harga muncul per tombol, tetapi total baru jelas di akhir. | Mudah: «mulai dari» di kartu, total berjalan sudah ada di tombol Tambah (`copy.addToCart(price)`). |
| **Bu Tini**, rombongan | Sulit: G6; tiap porsi berbeda berarti buka lembar ulang tanpa petunjuk. | Sulit: sama, plus percakapan panjang. | Sedang: «Tambah porsi lain dengan pilihan berbeda» menutup G6; angka porsi besar tetap lambat. |
| **Mark**, Inggris | Sedang: antarmuka ada EN, tetapi nama grup dan opsi mengikuti bahasa merchant. | Sedang: model bisa menjawab Inggris, nama opsi sama. | Sedang: sama dengan A. Keterbatasan data merchant, bukan pola. |
| **Pak Hadi**, senior | Sulit: tiga lapisan dialog (G4), ikon kecil, tidak jelas lembar milik chat atau menu. | Mudah untuk S1 dan S2 (satu pertanyaan, tombol besar), Sulit bila model salah paham. | Sedang: ringkasan di chat (G1) mengurangi ragu; lapisan masih dua. Kandidat uji «mode berpandu» (bagian 7). |
| **Bu Rani**, pemilik | Mudah: aturan satu sumber, sama dengan menu. | Sulit dipercaya: dua tempat aturan, risiko salah harga di chat. | Mudah: sama dengan A. |
| **Dimas**, kasir | Netral: struk dan Counter sama. | Risiko: pilihan yang ditafsir chat salah muncul di struk. | Netral. |

Ringkasan: C menang di enam dari tujuh persona atau seri. B hanya unggul untuk Pak Hadi, dan itu hipotesis tentang satu persona. Tidak ada pola yang menyelesaikan S3 (lima tingkat) dengan baik di HP; saran: batasi tampilan ke Kak Servi pada item dengan tingkat 1 sampai 3, dan item lebih dalam menampilkan «Buka menu lengkap» (lihat bagian 7, pertanyaan 4).

### Kekurangan C

- Tetap dua lapisan dialog; lapisan pertama (chat) menutupi menu yang sudah punya lembar yang sama.
- «Langsung terpilih» mengandalkan data yang belum tentu diisi merchant; bila kosong, tamu memilih semuanya.
- Ringkasan di chat (G1) menambah baris percakapan; di keranjang besar bisa memanjang. Perlu aturan ringkas (maksimal dua baris, sisanya «+3 lagi»).
- Semua nilai di bagian 4 belum teruji pada manusia.

## 5. Rekomendasi pola C

1. **Kartu menu yang jujur (G2, G3).** Item dengan pilihan wajib menampilkan «mulai dari Rp…» (harga terendah yang sah dari menu, bukan harga yang dikarang) dan tombol «Pilih» (sudah ada), dan kartu item itu memuat «Perlu pilihan dulu» (per kartu, jadi dish polos di hasil yang sama tidak ikut), bukan «Atur jumlahnya di bawah» untuk semua.
2. **Ringkasan pilihan di chat setelah Tambah (G1).** Satu baris dari server: «Mie Pedas · Level 3 · Telur · Rp28.000» dengan tombol «Ubah» (membuka lembar yang sama, memakai «Ubah pilihan» keranjang yang sudah ada). Teks dari templat tetap, harga dari menu.
3. **Bilah «Kurang n pilihan».** Tidak perlu kode baru: tombol Tambah di lembar sudah berubah menjadi «Pilih 1 lagi di Ukuran» selama ada grup wajib yang kurang, total tetap terlihat, dan mengetuknya memuat fokus ke grup itu (`firstShortfall`, `ItemSheet.tsx`). Saya mengusulkannya sebagai bilah terpisah sebelum membaca bagian ini di kode; itu keliru.
4. **Default pintar = default merchant, bukan tebakan.** Studio sudah punya «Langsung terpilih» per opsi (`is_default`, `isDefault` di tipe menu, #447) dan lembar memilihkannya saat dibuka. Yang kurang: tanda «Pilihan cabang» agar tamu tahu itu bukan pilihannya sendiri dan bisa mengubahnya. Kak Servi tidak pernah memilihkan ukuran sendiri: sesuai keputusan owner 6 Nov, ukuran yang tidak disebut tamu tidak ditebak.
5. **Kata tamu sebagai usulan, bukan keputusan (G5).** Setelah ROB-02, bila tamu menulis «es kopi susu large less ice», server mencocokkan kata itu ke opsi yang sah; lembar terbuka dengan opsi itu sudah terpilih dan bertanda «Dari obrolan»; tamu tetap menekan Tambah. Kata yang tidak cocok dibuang dan grupnya dibiarkan kosong (aturan ADR-090).
6. **Porsi dengan pilihan berbeda (G6).** Setelah Tambah, chat menawarkan «Tambah satu lagi dengan pilihan lain» (membuka lembar kosong) di samping stepper jumlah untuk pilihan yang sama. Tanpa ini, lima porsi berbeda tetap lambat.
7. **Lapisan dialog (G4).** Escape dan geser ke bawah menutup lapisan paling atas saja; tombol kembali di langkah tingkat 4 dan 5 menutup langkah dulu. Fokus kembali ke kartu menu yang tadi diketuk, bukan ke tombol mengambang.
8. **Validasi wajib tetap di server.** Tombol Tambah tidak pernah menjadi satu-satunya penjaga; `buildOrderLines` menolak keranjang yang tidak lengkap, dan chat menampilkan pesan yang sama dengan checkout bila ditolak.

## 6. Desain yang diminta dari Desain (Figcraft)

Belum dibuat; saya tidak punya akses menulis ke Figcraft dari sesi ini. Tiga frame untuk papan «ROB» di file «Refactor UI Order»: (a) kartu menu dengan «mulai dari» dan tombol «Pilih», (b) ringkasan pilihan di chat dengan «Ubah» dan «Tambah satu lagi dengan pilihan lain», (c) lembar dari chat dengan bilah «Kurang n pilihan» dan tanda «Pilihan cabang». Tautan file ada di `figcraft-tautan.md` bagian «Refactor UI Order».

## 7. Pertanyaan untuk owner

1. Setujui pola C sebagai arah ROB-03b? (Rekomendasi: ya.)
2. Item dengan lebih dari 3 tingkat: tampilkan di Kak Servi, atau arahkan «Buka menu lengkap»? (Rekomendasi: arahkan, sampai ada data pemakaian.)
3. «Mode berpandu» (satu grup per layar sejak tingkat 1, memakai komponen langkah yang sudah ada) untuk item dengan tiga grup wajib atau lebih: diuji A/B di Nostro dengan C polos? (Rekomendasi: ya, hanya bila wawancara Pak Hadi menunjukkan kebingungan.)
4. Paket wawancara 5 tamu dan 3 staf Nostro (panduan di `persona-wawancara.md`) dibatalkan owner 7 Nov 2026; keputusan diambil dari benchmark. Tiga pertanyaan khusus pilihan wajib (bagian 8) ikut tidak ditanyakan.

## 8. Cara mengukur sungguhan (setelah disetujui dan dibangun)

Kejadian yang dicatat per sesi chat (tanpa teks tamu): lembar dibuka dari chat; lembar ditutup tanpa Tambah; Tambah berhasil; ketukan Tambah yang ditolak karena kurang pilihan; jumlah ketukan dari buka sampai Tambah; waktu dari buka sampai Tambah; chat sampai checkout. Pembanding: jalur yang sama dari menu (tanpa chat). Kriteria usulan, **semuanya asumsi** sampai ada garis dasar: jalur chat tidak lebih buruk dari jalur menu pada waktu buka-sampai-Tambah, dan kejadian «ditolak karena kurang pilihan» tidak lebih sering. Angka ambang ditetapkan dari data menu dulu, bukan dari tebakan sekarang.

Tiga pertanyaan tambahan untuk wawancara: (1) «Tunjukkan bagaimana Kakak memesan mie dengan level pedas dan telur lewat ini» (amati, jangan bantu); (2) «Setelah memilih, apa yang Kakak yakini sudah masuk keranjang?»; (3) «Untuk lima porsi dengan pilihan berbeda, apa yang Kakak lakukan?».

## 9. Dampak pada ROB-03

ROB-03 (#982) bisa merge dengan lembar bawaan sebagai keadaannya sekarang karena saklar mati dan jawabannya masih contoh. Perbaikan di bagian 5 dikerjakan sebagai ROB-03b, PR kecil sendiri ke `main` setelah #982 merge dan setelah owner menyetujui dokumen ini. Tidak ada migrasi untuk butir 1, 2, 3, 6, 7; butir 4 hanya menambah tanda di lembar; butir 5 menunggu ROB-02.

## 10. Yang dikerjakan di ROB-03b (7 Nov 2026)

Dikerjakan, dengan tes: butir 1 (kartu «mulai dari» hanya bila harga memang bisa naik, «Perlu pilihan dulu» per kartu), butir 2 (ringkasan di chat dengan «Ubah», juga setelah mengubah), butir 6 («Tambah satu lagi dengan pilihan lain»), butir 7 (Escape menutup satu lapisan: langkah dulu, lalu lembar; tes di `tests/item-sheet-customization-v2-dom.test.ts`), butir 4 (tanda «Pilihan cabang», hanya di lembar yang dibuka dari chat; kata «toko» tidak dipakai di teks tamu, #428), dan pertanyaan 2 (item lebih dalam dari tiga tingkat menampilkan «Pilih di menu», yang menutup chat dan membuka lembar di menu). Event `order.kak_servi_sheet` (dibuka, ditutup tanpa menambah, ditambah, dengan jumlah tingkat) untuk bagian 8.

Butir 3 tidak perlu kode (bagian 5). Butir 5 menunggu route model (ROB-02). «Mode berpandu» (pertanyaan 3) tidak dikerjakan sampai data pemakaian setelah rilis menunjukkan kebingungan. Pertanyaan 4 (siapa mewawancarai) tidak dijalankan (owner, 7 Nov 2026).

Batas: dicek lewat tes DOM, belum diamati pada tamu atau di perangkat; kartu «mulai dari» menjumlahkan hanya grup wajib tingkat 1 (batas bawah, bukan penawaran harga).
