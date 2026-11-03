<!-- Salinan bagian CRM dari servana-design/pesan/teks-balasan-wa.md (3 Nov 2026), sampai sebelum bagian order. tests/wa-keyword-replies.test.ts membandingkan teks balasan di kode dengan baris "Servana:" di sini. Jangan disunting di sini; salin ulang bila desain berubah. -->

## Teks balasan WA (sumber untuk review PM, QA, engineering)

Dihasilkan dari kode kanvas Fase 2 (v64+). Teks persis seperti di bubble. `*x*` = tebal di WhatsApp. Nama, angka, dan menu adalah contoh; di produksi dari database. Setiap balasan memakai nama cabang. "Catatan" = alasan desain atau pertanyaan terbuka (USULAN = belum disetujui).

### f2-wa-1-cek
**Satu merchant** (pengirim: Servana)
- Tamu: `POIN`
- Servana: Halo Kak Rani. Di *Nostro Cafe Tebet* poin Kakak *120* (senilai Rp24.000). Voucher aktif: 1. Balas TUKAR untuk lihat hadiah.
- Catatan: 1 pesan, 1 balasan. Isinya sama dengan Poin saya: poin dan voucher aktif, hanya nama depan. Nilai rupiah diambil dari aturan poin merchant. Angka contoh. Balasan tidak memuat promo.

**Mode stempel** (pengirim: Servana)
- Tamu: `POIN`
- Servana: Halo Kak Rani. Di *Nostro Cafe Tebet* stempel Kakak *6 dari 9*, 3 lagi dapat Gratis 1 Kopi Susu Gula Aren. Voucher aktif: 0.
- Tamu: `TUKAR`
- Servana: Di Nostro Cafe Tebet hadiah diambil lewat kartu stempel penuh. Tunjukkan nomor HP Kakak di kasir.
- Catatan: Merchant mode stempel: kata di layar mengikuti mode program. TUKAR tidak membuat kode; kartu penuh dilayani lookup kasir (#403). Teks sesuai keputusan PM CRM 3 Nov.

**Banyak merchant** (pengirim: Servana)
- Tamu: `POIN`
- Servana: Halo Kak Rani. Nomor ini terdaftar di 3 tempat. Balas angka 1-3 untuk pilih: / 1. Nostro Cafe / 2. Kedai Contoh / 3. Roti Contoh
- Tamu: `1`
- Servana: Halo Kak Rani. Di *Nostro Cafe Tebet* poin Kakak *120* (senilai Rp24.000). Voucher aktif: 1. Balas TUKAR untuk lihat hadiah.
- Catatan: Nomor di beberapa merchant: daftar bernomor, balas angka untuk memilih. Daftar berlaku 10 menit. Nama merchant selalu disebut. Nama kedai selain Nostro adalah contoh.

**Pilihan hangus** (pengirim: Servana)
- Tamu: `POIN`
- Servana: Halo Kak Rani. Nomor ini terdaftar di 3 tempat. Balas angka 1-3 untuk pilih: / 1. Nostro Cafe / 2. Kedai Contoh / 3. Roti Contoh
- Tamu: `2`
- Servana: Pilihan tadi sudah tidak berlaku. Balas POIN untuk mulai lagi.
- Catatan: Angka dibalas setelah 10 menit (13 menit di sini): tidak dianggap pilihan. Teks disetujui PM CRM; berlaku 10 menit.

**Belum terdaftar** (pengirim: Servana)
- Tamu: `POIN`
- Servana: Nomor ini belum terdaftar di toko mana pun yang kami layani.
- Catatan: Nomor tidak dikenal: tidak membuat profil dan tidak membuka data apa pun. Nomor bersama memakai "Servana"; nomor milik merchant memakai nama merchant itu. Tanpa daftar merchant lain (keputusan PM CRM).

### f2-wa-2-tukar
**Tukar** (pengirim: Servana)
- Tamu: `TUKAR`
- Servana: Hadiah yang bisa Kakak tukar di *Nostro Cafe Tebet* (poin Kakak *120*): / 1. Gratis 1 Kopi Susu Gula Aren, 50 poin / 2. Gratis 1 Almond Croissant, 80 poin / Balas angka untuk memilih.
- Tamu: `1`
- Servana: Tukar *Gratis 1 Kopi Susu Gula Aren* dengan 50 poin? Balas *LANJUT* dalam 10 menit untuk membuat kodenya. Poin baru dikurangi saat kode dipakai di kasir.
- Tamu: `LANJUT`
- Servana: Kode tukar Kakak: *KOPI7Q2X*. Gratis 1 Kopi Susu Gula Aren di Nostro Cafe Tebet. Berlaku 15 menit, sampai 10.58. Tunjukkan kode ini di kasir. Poin Kakak 120, berkurang 50 saat kode dipakai.
- Tamu: `LANJUT`
- Servana: Kode *KOPI7Q2X* masih berlaku sampai 10.58. Tunjukkan di kasir.
- Catatan: Dua langkah. Poin dikurangi saat kode dipakai di kasir, bukan saat dibuat. Satu kode aktif per tamu per merchant; kode baru membatalkan yang lama. Konfirmasi berlaku 10 menit. Angka contoh.

**Poin kurang** (pengirim: Servana)
- Tamu: `TUKAR`
- Servana: Belum ada hadiah yang cukup dengan poin Kakak. Gratis 1 Kopi Susu Gula Aren butuh 50 poin, poin Kakak 20.
- (sistem) Bila poin berubah saat angka dibalas (dipakai di tempat lain):
- Tamu: `2`
- Servana: Poin Kakak 40, hadiah ini butuh 80.
- Catatan: Kasus poin kurang (disetujui PM CRM): daftar hanya memuat hadiah terjangkau. Kalau tidak ada, balasan menyebut hadiah termurah. "Hadiah ini butuh" hanya muncul bila poin berubah di tengah jalan.

**YA dua struk** (pengirim: Servana)
- Servana: Makasih sudah mampir ke Nostro Cafe Tebet! Struk pesanan #A-133 (Rp79.200) bisa dilihat di servana.jamalullail.id/s/k7Qm2x ya. / Balas POIN untuk cek poin. / Mau terima kabar dari Nostro Cafe Tebet? Balas YA.
- Servana: Makasih sudah mampir ke Kedai Contoh! Struk pesanan #B-27 bisa dilihat di servana.jamalullail.id/s/p3Wz8n ya. / Mau terima kabar dari Kedai Contoh? Balas YA.
- Tamu: `YA`
- Servana: Kami menemukan lebih dari satu struk. Sebut nama cabangnya, atau balas BANTUAN.
- Tamu: `Nostro Tebet`
- Servana: Terima kasih, Kak Rani. Kakak akan menerima kabar dan promo dari Nostro Cafe Tebet. Balas BERHENTI kapan saja untuk berhenti.
- Catatan: Dua struk, dua merchant, 24 jam: tidak menebak. Teks disetujui PM CRM. Izin hanya untuk merchant yang dipilih, 24 jam dari struk itu.

**YA nama salah** (pengirim: Servana)
- Servana: Makasih sudah mampir ke Nostro Cafe Tebet! Mau terima kabar dari Nostro Cafe Tebet? Balas YA.
- Servana: Makasih sudah mampir ke Kedai Contoh! Mau terima kabar dari Kedai Contoh? Balas YA.
- Tamu: `YA`
- Servana: Kami menemukan lebih dari satu struk. Sebut nama cabangnya, atau balas BANTUAN.
- Tamu: `yang kemarin`
- Servana: Kami menemukan lebih dari satu struk. Sebut nama cabangnya, atau balas BANTUAN.
- Tamu: `bingung`
- (sistem) Diam. Pertanyaan diulang sekali saja. Izin tidak tercatat.
- Catatan: Nama cabang tidak cocok: ulangi sekali, lalu diam. Pencocokan tidak peka huruf besar/kecil dan boleh nama sebagian ("tebet" cocok dengan Nostro Cafe Tebet). Izin hanya tercatat untuk satu merchant yang dipilih, 24 jam dari struk itu.

**YA** (pengirim: Servana)
- Servana: Makasih sudah mampir ke Nostro Cafe Tebet! Struk pesanan #A-133 (Rp79.200) bisa dilihat di servana.jamalullail.id/s/k7Qm2x ya. / Balas POIN untuk cek poin. / Mau terima kabar dari Nostro Cafe Tebet? Balas YA.
- Tamu: `YA`
- Servana: Terima kasih, Kak Rani. Kakak akan menerima kabar dan promo dari Nostro Cafe Tebet. Balas BERHENTI kapan saja untuk berhenti.
- Catatan: YA dibalas 20 jam setelah struk: izin promo tercatat dengan sumber "balasan WA". Baris "Mau terima kabar dari {{cabang}}? Balas YA." hanya untuk tamu yang belum berizin promo, tanpa hadiah atau keuntungan: permintaan izin, bukan promo (keputusan PM CRM).

**YA lewat 24 jam** (pengirim: Servana)
- Servana: Makasih sudah mampir ke Nostro Cafe Tebet! Struk pesanan #A-133 (Rp79.200) bisa dilihat di servana.jamalullail.id/s/k7Qm2x ya. / Balas POIN untuk cek poin. / Mau terima kabar dari Nostro Cafe Tebet? Balas YA.
- Tamu: `YA`
- Servana: Kata YA hanya berlaku sampai 24 jam setelah struk. Ini yang bisa Kakak kirim: / POIN: cek poin dan voucher / VOUCHER: lihat voucher aktif / TUKAR: tukar poin dengan hadiah / BANTUAN: daftar ini / BERHENTI: berhenti terima promo
- Catatan: YA lewat 24 jam: tidak mencatat izin, dibalas daftar BANTUAN. Kalimat pembuka disetujui PM CRM; berlaku 24 jam.

**BANTUAN stempel** (pengirim: Servana)
- Tamu: `bantuan`
- Servana: Kakak bisa kirim: / STEMPEL: cek kartu stempel / VOUCHER: lihat voucher aktif / BANTUAN: daftar ini / BERHENTI: berhenti terima promo
- Catatan: BANTUAN mode stempel: STEMPEL menggantikan POIN, tanpa TUKAR. Tidak menampilkan POIN dan STEMPEL sekaligus (PM CRM).

**BANTUAN** (pengirim: Servana)
- Tamu: `bantuan`
- Servana: Kakak bisa kirim: / POIN: cek poin dan voucher / VOUCHER: lihat voucher aktif / TUKAR: tukar poin dengan hadiah / BANTUAN: daftar ini / BERHENTI: berhenti terima promo
- Catatan: BANTUAN mode poin: POIN, VOUCHER, TUKAR, BANTUAN, BERHENTI. Mode stempel memakai STEMPEL, bukan POIN, dan TUKAR menjawab kalimat kartu penuh. Besar kecil huruf tidak berpengaruh.

### f2-wa-3-pengaman
**Kata tak dikenal** (pengirim: Servana)
- Tamu: `halo kak, buka jam berapa ya?`
- Servana: Maaf, kami hanya mengerti POIN, VOUCHER, TUKAR, dan BANTUAN.
- Tamu: `jadi buka jam berapa?`
- (sistem) Tidak ada balasan: kata tak dikenal dibalas sekali per 24 jam per nomor, supaya tidak saling membalas.
- Catatan: Merchant mode poin (mode stempel menampilkan STEMPEL, VOUCHER, BANTUAN, bukan POIN dan TUKAR). Tamu bertanya hal lain: dibalas sekali, lalu diam. Pertanyaan bebas bukan tugas CRM; order dan tanya jawab oleh agen AI adalah pekerjaan terpisah (PM ordering).

**Batas pesan** (pengirim: Servana)
- (sistem) 6 pesan POIN sebelumnya sudah dibalas
- Tamu: `POIN`
- (sistem) Pesan ke-7 dalam 1 menit: tidak dibalas, dicatat di log. Batas 6 per menit dan 30 per jam per nomor.
- Catatan: Batas pesan masuk. Tidak ada balasan "kebanyakan", karena balasan itu sendiri bisa memicu pesan balik. Tamu bisa mengirim lagi setelah menit berikutnya.

**Saklar mati** (pengirim: Servana)
- Tamu: `POIN`
- (sistem) Saklar "Balas pesan tamu di WhatsApp" mati: tidak ada balasan.
- Tamu: `BERHENTI`
- Servana: Baik, Anda tidak akan menerima promo lagi dari Nostro Cafe Tebet.
- Catatan: Saklar mati: hanya BERHENTI dan STOP yang dibalas, karena itu hak tamu dan tidak boleh bergantung pada pengaturan owner.

**Diabaikan** (pengirim: Servana)
- Tamu: `[stiker]`
- Tamu: `[foto]`
- (sistem) Pesan tanpa teks (stiker, foto), pesan grup, dan pesan dari nomor Servana sendiri diabaikan.
- Catatan: Tidak ada balasan dan tidak ada profil dibuat. Setiap pesan tetap masuk log audit tanpa kode tukar atau kode OTP penuh.

### f2-wa-4-voucher
**Voucher ada** (pengirim: Servana)
- Tamu: `VOUCHER`
- Servana: Voucher aktif di Nostro Cafe Tebet: 1. Diskon Rp10.000, berlaku sampai 15 Nov. Tunjukkan nomor HP Kakak di kasir.
- Catatan: Voucher aktif: tanpa kode voucher, kasir mencari lewat nomor HP (lookup kasir #403). Teks dari PM CRM. Angka contoh.

**Voucher kosong** (pengirim: Servana)
- Tamu: `VOUCHER`
- Servana: Belum ada voucher aktif di Nostro Cafe Tebet.
- Catatan: Tidak ada voucher. Tanpa ajakan atau promo.

**Sudah punya kode** (pengirim: Servana)
- Tamu: `TUKAR`
- Servana: Kakak masih punya kode *KOPI7Q2X* sampai 10.58. Balas TUKAR lagi hanya kalau mau memilih hadiah lain, kode lama akan diganti.
- Tamu: `TUKAR`
- Servana: Hadiah yang bisa Kakak tukar di *Nostro Cafe Tebet* (poin Kakak *120*): / 1. Gratis 1 Kopi Susu Gula Aren, 50 poin / 2. Gratis 1 Almond Croissant, 80 poin / Balas angka untuk memilih.
- Catatan: TUKAR saat sudah punya kode aktif: kode aktif ditampilkan dulu, peringatan hanya sekali; TUKAR kedua melanjutkan ke daftar. Satu kode aktif per tamu per merchant.

**LANJUT hangus** (pengirim: Servana)
- Servana: Tukar *Gratis 1 Kopi Susu Gula Aren* dengan 50 poin? Balas *LANJUT* dalam 10 menit untuk membuat kodenya. Poin baru dikurangi saat kode dipakai di kasir.
- Tamu: `LANJUT`
- Servana: Konfirmasi tadi sudah tidak berlaku. Balas TUKAR untuk mulai lagi.
- Catatan: LANJUT setelah 10 menit (12 menit di sini): tidak membuat kode.

**Hadiah habis** (pengirim: Servana)
- Servana: Tukar *Gratis 1 Kopi Susu Gula Aren* dengan 50 poin? Balas *LANJUT* dalam 10 menit untuk membuat kodenya. Poin baru dikurangi saat kode dipakai di kasir.
- Tamu: `LANJUT`
- Servana: Maaf, hadiah ini baru saja habis. Balas TUKAR untuk pilih yang lain.
- Catatan: Hadiah jadi tidak tersedia saat LANJUT: tidak ada kode, poin tidak berubah.

**Angka tanpa daftar** (pengirim: Servana)
- Tamu: `2`
- Servana: Tidak ada daftar yang sedang dibuka. Kirim POIN atau TUKAR untuk mulai.
- Catatan: Angka tanpa daftar aktif (daftar belum dibuat atau sudah lewat 10 menit).

**BERHENTI dua cabang** (pengirim: Servana)
- Tamu: `BERHENTI`
- Servana: Baik, Anda tidak akan menerima promo lagi dari Nostro Cafe Tebet dan Kedai Contoh.
- Catatan: BERHENTI di nomor Servana: mencabut izin promo setiap merchant yang mengirim promo ke tamu ini lewat nomor Servana dalam 30 hari terakhir, dan menyebut namanya. Satu merchant: "dari {{cabang}}". Tidak ada promo dalam 30 hari: balasan "tidak dikenali" di bawah.

**BERHENTI tak dikenal** (pengirim: Servana)
- Tamu: `BERHENTI`
- Servana: Kami belum bisa mengenali nomor ini. Hubungi toko langsung.
- (sistem) Dibalas sekali per 24 jam per nomor. Tidak ada promo yang dicabut, karena nomor tidak terpetakan ke profil.
- Catatan: BERHENTI atau STOP dari nomor yang tidak terpetakan. Dibalas sekali per 24 jam.

**Tanpa nama** (pengirim: Servana)
- Tamu: `POIN`
- Servana: Halo Kak. Di *Nostro Cafe Tebet* poin Kakak *120* (senilai Rp24.000). Voucher aktif: 1. Balas TUKAR untuk lihat hadiah.
- Tamu: `STEMPEL`
- Servana: Halo Kak. Di *Nostro Cafe Tebet* stempel Kakak *6 dari 9*, 3 lagi dapat Gratis 1 Kopi Susu Gula Aren. Voucher aktif: 0.
- Catatan: Profil tanpa nama: sapaan "Halo Kak." tanpa nama, bukan "Halo Kak null" atau nomor HP. Berlaku untuk POIN dan STEMPEL. Balasan VOUCHER memang tanpa sapaan. Tanpa promo, nama depan saja bila ada. Angka contoh.

**3 voucher** (pengirim: Servana)
- Tamu: `VOUCHER`
- Servana: Voucher aktif di Nostro Cafe Tebet: / 1. Diskon Rp10.000, berlaku sampai 15 Nov / 2. Gratis 1 Kopi Susu Gula Aren, berlaku sampai 20 Nov / 3. Diskon 10%, berlaku sampai 30 Nov / Tunjukkan nomor HP Kakak di kasir.
- Catatan: Lebih dari satu voucher: daftar bernomor, tiap baris nama, nilai dan berlaku sampai. Tanpa kode voucher; kasir mencari lewat nomor HP. Angka contoh.

**7 voucher** (pengirim: Servana)
- Tamu: `VOUCHER`
- Servana: Voucher aktif di Nostro Cafe Tebet: / 1. Diskon Rp10.000, berlaku sampai 15 Nov / 2. Gratis 1 Kopi Susu Gula Aren, berlaku sampai 20 Nov / 3. Diskon 10%, berlaku sampai 30 Nov / 4. Gratis 1 Almond Croissant, berlaku sampai 2 Des / 5. Diskon Rp5.000, berlaku sampai 5 Des / Dan 2 voucher lain, lihat di Poin saya. / Tunjukkan nomor HP Kakak di kasir.
- Catatan: Lebih dari 5 voucher: lima pertama (berlaku paling cepat habis lebih dulu), lalu "Dan N voucher lain, lihat di Poin saya." N = sisa. Urutan 5 teratas: yang paling cepat berakhir. Angka contoh.

**STOP SEMUA** (pengirim: Servana)
- Tamu: `STOP SEMUA`
- Servana: Baik, Kakak tidak akan menerima pesan WhatsApp dari Servana untuk akun di Nostro Cafe Tebet dan Kedai Contoh lagi (struk, poin, promo), kecuali kode verifikasi yang Kakak minta.
- Catatan: STOP SEMUA di nomor Servana: menyebut tiap cabang/merchant yang sebelumnya mengirim ke tamu ini, dan bahwa struk, poin dan promo di WhatsApp berhenti (ADR-086); hanya kode verifikasi yang diminta tamu tetap datang; email tidak terpengaruh. Satu merchant: "untuk akun di {cabang}". Tidak pernah kena batas laju. Perilaku sudah ada; ini teks resminya.

