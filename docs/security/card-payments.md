# Pembayaran kartu: catatan keamanan dan PCI (PAY-14)

Keputusan pemilik, 14 Nov 2026: kartu dibangun lengkap dengan pengaman. Dokumen ini mencatat apa yang dilakukan kode dan apa yang masih tanggung jawab operator.

## Mengapa Servana menyentuh data kartu

API kartu Singapay (`POST /api/v2.0/card/{account}/payment`) meminta nomor kartu, masa berlaku, CVV, nama dan email pemegang kartu, serta alamat tagihan dari server merchant. Spesifikasinya tidak punya kolom token. Panduan Singapay menyebut data kartu tidak menyentuh server merchant, tetapi API yang ada menuntut sebaliknya. Karena itu server Order dan Pay memproses nomor kartu mentah, sehingga cakupan PCI DSS adalah SAQ D, bukan SAQ A.

## Yang dilakukan kode

- Nomor kartu, masa berlaku dan CVV hanya hidup di memori satu permintaan. Dari peramban ke Order (HTTPS), dari Order ke Pay (HTTPS), dari Pay ke Singapay (HTTPS), lalu dibuang.
- Tidak disimpan: bukan di tabel Order maupun Pay, bukan di `metadata`, bukan di peristiwa (`events`), `audit_log`, atau jawaban API.
- Tidak masuk hash kunci idempotensi: Pay menghitung hash dari badan permintaan tanpa kartu, karena hash nomor kartu bisa ditebak.
- Tidak masuk log, Sentry, atau PostHog. Pesan galat Singapay untuk panggilan kartu tidak diteruskan (kalimat tetap dan kode status saja), karena pesannya bisa mengulang nomor kartu. Pesan validasi Pay tidak pernah memuat nilai yang ditolak.
- Kolom kartu di peramban: `autocomplete` mati, tidak disimpan di localStorage, dan dihapus dari state setelah dikirim.
- Pembatasan laju ada di route kartu Order (per alamat dan per pesanan; PR bagian Order). Pay sendiri tidak punya pembatas pada `POST /v1/payments`: ia hanya menerima klien terautentikasi, yaitu server Order. Percobaan kartu dari luar harus lewat Order.
- Pembayaran dianggap lunas hanya dari pengecekan status server ke Singapay, bukan dari halaman 3-D Secure atau pengalihan peramban.
- Hanya kartu uji sandbox Singapay yang dipakai dalam tes dan QA. Jangan pernah memakai kartu asli di dev.

## Penagihan yang hasilnya tidak diketahui

Bila Singapay tidak menjawab (timeout, koneksi putus, 5xx, atau jawaban 200 tanpa id), kartu mungkin sudah ditagih. Pay tidak membatalkan transaksi dan tidak mengulang: pembayaran dan percobaannya tetap tercatat (tanpa id Singapay), instruksinya `card_processing`, dan satu baris `audit_log` `payment.charge_outcome_unknown` ditulis. Kunci idempotensi yang sama membalas jawaban itu, bukan menagih lagi. Pembayaran tidak pernah dianggap lunas tanpa id (statusnya tetap menunggu sampai kedaluwarsa). Operator mencocokkan baris itu dengan dasbor Singapay berdasarkan `provider_ref` (`merchant_reff_no`); bila uang masuk, kembalikan lewat dasbor Singapay.

## Yang tetap menjadi tugas operator (SAQ D)

- Mengisi dan menyimpan SAQ D serta Attestation of Compliance tahunan.
- Memastikan server Order dan Pay hanya menerima TLS 1.2 atau lebih baru, tanpa log akses yang memuat badan permintaan (proxy, Coolify, penyedia hosting).
- Pemindaian kerentanan berkala dan kebijakan akses yang membatasi siapa yang bisa masuk ke server.
- Memeriksa dengan Singapay apakah ada alur token atau halaman kartu yang di-host mereka. Jika ada, pindah ke sana akan menurunkan cakupan ke SAQ A.

## Asumsi yang belum dibuktikan di sandbox

- Jalur `inquiry-status` dan `cancel` untuk kartu mengikuti pola e-wallet; `merchant_reff_no` diterima pada pembayaran kartu; `payment_url` selalu ada bila `requires_3ds` benar. Bila ada yang berbeda, perbaiki adapter dan catat di sini.
