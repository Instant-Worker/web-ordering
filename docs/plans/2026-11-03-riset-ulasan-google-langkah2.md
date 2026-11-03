# Riset Langkah 2 ulasan Google: Google Business Profile API (#746)

Riset saja; tidak ada kode integrasi. Refs #746, lanjutan #406 (Langkah 1: PR #778, ADR-094). Dibaca 3 Nov 2026 dari halaman resmi Google. Tanda **ASUMSI** berarti belum terbukti dari sumber resmi dan harus dicek sebelum ada rencana kode. Kalimat di tanda kutip adalah kutipan halaman yang disebut.

## Desain (Figcraft)

No UI. Papan `crm-c6-ulasan` (Langkah 2, rancangan masa depan) ada di halaman CRM di `/mnt/project-files/servana-design/figcraft-tautan.md`; belum disetujui dan tidak dibangun (Q-ULS-13).

## Ringkasan dan rekomendasi

**Tunda Langkah 2; pertahankan jalur tautan ulasan (Langkah 1).** Alasan: (1) akses API harus disetujui Google per proyek dan prosesnya tidak bisa kami percepat; (2) kebijakan Google melarang membalas ulasan secara otomatis tanpa persetujuan khusus dan tegas dari pengguna, jadi draf AI yang selalu ditinjau owner memang satu-satunya bentuk yang boleh; (3) data ulasan hanya boleh disimpan sementara (30 hari), padahal Penilaian tamu menampilkan riwayat; (4) tiap merchant harus login OAuth sendiri. Bila owner tetap ingin Langkah 2, bangun bertahap: baca ulasan lebih dulu, balasan setelahnya. Perkiraan pekerjaan di akhir.

## Temuan per pertanyaan issue

| Pertanyaan | Temuan | Sumber / status |
| --- | --- | --- |
| Akses API dan persetujuan | Proyek Google Cloud kami harus disetujui lewat formulir permintaan akses; "API is only visible in the Cloud console to accounts approved through the access request form". Tujuh API harus diaktifkan (My Business API, Account Management, Business Information, Lodging, Place Actions, Notifications, Verifications). Lama dan syarat persetujuan tidak disebut. | developers.google.com/my-business/content/basic-setup. Lama persetujuan: **ASUMSI** |
| Akses merchant (OAuth) | Data non-publik butuh OAuth 2.0 dengan scope `https://www.googleapis.com/auth/business.manage`; "End users ... need to manually sign in to use it". Klien tidak boleh memakai akses otomatis lewat proyek kami. Jadi setiap owner login dan memberi izin sendiri, dan akun yang login harus pengelola Profil Bisnis lokasi itu. | basic-setup; policies (developers.google.com/my-business/content/policies). Jenis akun yang dibutuhkan (pemilik vs pengelola): **ASUMSI** |
| Endpoint ulasan | Daftar ulasan: `GET /v4/accounts/{accountId}/locations/{locationId}/reviews`; banyak lokasi: `POST .../locations:batchGetReviews`. Balas: `PUT .../reviews/{reviewId}/reply` dengan `{"comment": ...}`; hapus balasan: `DELETE`. Balasan butuh Google Search/Maps diaktifkan untuk organisasi Workspace. | developers.google.com/my-business/content/review-data. Apakah v4 tetap didukung ke depan: **ASUMSI** |
| Kuota dan batas laju | Halaman batas menyebut 300 QPM untuk API Account Management, Business Information dan lainnya, dan edit Business Information maksimal 10 per menit per profil. **Tidak ada angka untuk API ulasan (v4)** di halaman itu. | developers.google.com/my-business/content/limits. Kuota ulasan: **ASUMSI** |
| Verifikasi per merchant | Verifikasi lokasi "can only be initiated by a direct request from the owner of the location". Lokasi merchant harus sudah terverifikasi di Profil Bisnis; kami tidak memverifikasi atas nama merchant. Apakah ulasan hanya terbaca untuk lokasi terverifikasi: **ASUMSI**. | policies |
| Biaya | Halaman batas tidak menyebut biaya atau harga untuk Business Profile APIs. Biaya nol adalah **ASUMSI** sampai Google mengonfirmasi tertulis. | limits |
| Penyimpanan token dan data (PDP) | Token OAuth per merchant harus dienkripsi dan dibatasi ke merchant itu (D1, D6). Isi ulasan: "stored temporarily for no more than 30 calendar days", tidak boleh "manipulated or aggregated in any way". Berarti ulasan tidak boleh jadi riwayat jangka panjang atau dihitung rata-ratanya di Penilaian tamu; hanya cache dan tampilan. Nama reviewer adalah data pribadi (UU PDP): dasar hukum dan masa simpan **ASUMSI**, perlu telaah. | policies. PDP: **ASUMSI** |
| Balasan otomatis / AI | Kami tidak boleh "automate or trigger review replies ... without the user's prior specific and express consent". Draf AI yang ditinjau dan dikirim owner satu per satu memenuhi syarat; balasan otomatis tidak. Pemberitahuan ke klien dalam 48 jam setelah perubahan atas akun mereka juga disyaratkan. | policies. Apakah satu persetujuan umum cukup: **ASUMSI** (anggap tidak) |
| Imbalan dan review gating | Merchant tidak boleh "offer incentives" untuk ulasan, dan tidak boleh "discourage or prohibit negative reviews, or selectively solicit positive reviews from customers". Mengajak hanya tamu 4-5 melanggar bunyi kalimat terakhir. Ajakan yang mewakili "a genuine experience" tanpa imbalan boleh. | support.google.com/contributionpolicy/answer/7400114 |
| Dampak ke Penilaian tamu | Ulasan Google bersama penilaian internal berarti dua sumber dengan aturan simpan berbeda (30 hari vs tanpa batas); ulasan Google tidak boleh dihitung ke rata-rata nilai Servana. Kolom "Ajakan ulasan" (Langkah 1) tidak berubah. | Penalaran dari kebijakan; bukan klaim Google |

## Risiko

1. **Persetujuan proyek** tidak di tangan kami; tanpa itu tidak ada integrasi. Satu proyek dipakai semua merchant, jadi pelanggaran satu merchant bisa mematikan semuanya.
2. **Review gating pada Langkah 1** adalah risiko kebijakan yang sudah ada, terlepas dari API. Lihat ADR-094 dan pertanyaan ke owner.
3. **Penyimpanan 30 hari** bertabrakan dengan gagasan "kotak ulasan" yang permanen.
4. **Dukungan:** token yang kedaluwarsa atau dicabut merchant harus ditangani (sambungkan ulang), seperti nomor WhatsApp terputus.

## Alternatif yang sudah ada

Tautan ulasan (Langkah 1) memberi nilai utama, ulasan bertambah, tanpa akses API, tanpa menyimpan data Google, dan tanpa persetujuan. Owner tetap membaca dan membalas ulasan di aplikasi Google Business Profile.

## Perkiraan pekerjaan bila dibangun (kasar, **ASUMSI**)

| Bagian | Isi | Perkiraan |
| --- | --- | --- |
| 0. Prasyarat | Ajukan akses proyek ke Google, uji dengan satu lokasi Nostro | menunggu Google; 0,5 hari kami |
| 1. Sambung akun | OAuth per merchant, token terenkripsi, pilih lokasi per cabang, putus sambungan, status "perlu sambung ulang" | 3 sampai 4 hari |
| 2. Baca ulasan | Tarik berkala, cache maksimal 30 hari, tampil di tab terpisah dari nilai internal | 2 sampai 3 hari |
| 3. Balasan | Draf AI (lewat seam `src/server/ai`), tinjau dan kirim owner, catat persetujuan dan pemberitahuan | 3 sampai 4 hari |
| 4. Tes dan penyiapan | Tes dengan klien Google palsu, telaah PDP, QA | 2 sampai 3 hari |

## Yang perlu diputuskan (PM CRM dan owner)

1. Bangun, tunda, atau tetap tautan saja (rekomendasi: tunda).
2. Telaah PDP untuk nama reviewer dan token.
3. Putuskan "Ajak siapa" di Langkah 1 (kebijakan di atas).
4. Persetujuan tertulis PM CRM di issue #746 sebelum ada kode.

## Definition of Done

- [x] Dokumen riset dengan sumber resmi tiap klaim; yang belum terbukti ditandai ASUMSI.
- [x] Rekomendasi jelas.
- [ ] Persetujuan tertulis PM CRM di #746.

## Verification

Docs saja. Sumber dibaca 3 Nov 2026; halaman Google berubah, jadi bacaan ulang wajib sebelum rencana kode.

## Rollout

None.

## Plan review

Satu putaran: klaim tanpa sumber resmi dipindah ke kolom ASUMSI; angka kuota ulasan tidak diisi karena tidak ada di halaman batas.
