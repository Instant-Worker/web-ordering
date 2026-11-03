# Riset Langkah 2 ulasan Google: Google Business Profile API (#746)

Riset saja; tidak ada kode integrasi. Refs #746, lanjutan #406 (Langkah 1: PR #778, yang mengusulkan ADR-094; belum di main). Dibaca 3 Nov 2026 dari halaman resmi Google. Tanda **ASUMSI** berarti belum terbukti dari sumber resmi dan harus dicek sebelum ada rencana kode. Kalimat di tanda kutip adalah kutipan halaman yang disebut.

## Desain (Figcraft)

No UI. Papan `crm-c6-ulasan` (Langkah 2, rancangan masa depan) ada di halaman CRM di `/mnt/project-files/servana-design/figcraft-tautan.md`; belum disetujui dan tidak dibangun (Q-ULS-13).

## Ringkasan dan rekomendasi

**Tunda Langkah 2; pertahankan jalur tautan ulasan (Langkah 1).** Alasan: (1) akses API harus disetujui Google per proyek dan prosesnya tidak bisa kami percepat; (2) kebijakan Google melarang membalas ulasan secara otomatis tanpa persetujuan khusus dan tegas dari pengguna, jadi draf AI yang selalu ditinjau owner memang satu-satunya bentuk yang boleh; (3) data ulasan hanya boleh disimpan sementara (30 hari), padahal Penilaian tamu menampilkan riwayat; (4) tiap merchant harus login OAuth sendiri. Bila owner tetap ingin Langkah 2, bangun bertahap: baca ulasan lebih dulu, balasan setelahnya. Perkiraan pekerjaan di akhir.

## Temuan per pertanyaan issue

| Pertanyaan | Temuan | Sumber / status |
| --- | --- | --- |
| Akses API dan persetujuan | Proyek Google Cloud kami harus disetujui lewat formulir permintaan akses: "The Google My Business API is only visible in the Google Cloud console to users who submit and receive approval for their Google Account through the access request form." Syarat pemohon: mengelola Profil Bisnis Google (GBP) yang "verified and active for 60+ days", dan "a website representing the business listed on the GBP"; permintaan dikirim dari email yang tercatat sebagai owner atau manager GBP itu. Status persetujuan dicek lewat kuota di Cloud Console: 0 QPM berarti belum disetujui, 300 QPM berarti disetujui. Tujuh API harus diaktifkan (My Business API, Account Management, Business Information, Lodging, Place Actions, Notifications, Verifications). Lama pemrosesan formulir tidak disebut: **ASUMSI**. | developers.google.com/my-business/content/prereqs dan /basic-setup |
| Akses merchant (OAuth) | Data non-publik butuh OAuth 2.0 dengan scope `https://www.googleapis.com/auth/business.manage`; policies, bagian "Automated use of your Business Profile project": "End users ... need to manually sign in to use it". Klien tidak boleh memakai akses otomatis lewat proyek kami. Catatan di bagian yang sama: "This policy doesn't restrict your own use of the Business Profile APIs in a programmatic or automated way", jadi tarikan terjadwal oleh Servana sendiri tidak dibatasi; yang dilarang adalah memberi pihak ketiga akses programatik lewat proyek kami ("You cannot provide indirect access to your Business Profile project"). Jadi setiap owner login dan memberi izin sendiri, dan akun yang login harus pengelola Profil Bisnis lokasi itu. | basic-setup; policies (developers.google.com/my-business/content/policies). Jenis akun yang dibutuhkan (pemilik vs pengelola): **ASUMSI** |
| Endpoint ulasan | Daftar ulasan: `GET /v4/accounts/{accountId}/locations/{locationId}/reviews`; banyak lokasi: `POST .../locations:batchGetReviews`. Balas: `PUT .../reviews/{reviewId}/reply` dengan `{"comment": ...}`; hapus balasan: `DELETE`. Balasan butuh Google Search/Maps diaktifkan untuk organisasi Workspace. | developers.google.com/my-business/content/review-data. Apakah v4 tetap didukung ke depan: **ASUMSI** |
| Kuota dan batas laju | Halaman batas menyebut 300 QPM untuk API Account Management, Business Information dan lainnya, dan edit Business Information maksimal 10 per menit per profil. **Tidak ada angka untuk API ulasan (v4)** di halaman itu. | developers.google.com/my-business/content/limits. Kuota ulasan: **ASUMSI** |
| Verifikasi per merchant | Verifikasi lokasi "can only be initiated by a direct request from the owner of the location". Lokasi merchant harus sudah terverifikasi di Profil Bisnis; kami tidak memverifikasi atas nama merchant. Apakah ulasan hanya terbaca untuk lokasi terverifikasi: **ASUMSI**. | policies |
| Biaya | Halaman batas tidak menyebut biaya atau harga untuk Business Profile APIs. Biaya nol adalah **ASUMSI** sampai Google mengonfirmasi tertulis. | limits |
| Penyimpanan token dan data (PDP) | Token OAuth per merchant harus dienkripsi dan dibatasi ke merchant itu (D1, D6). Isi ulasan: "stored temporarily for no more than 30 calendar days", tidak boleh "manipulated or aggregated in any way". Berarti ulasan tidak boleh jadi riwayat jangka panjang atau dihitung rata-ratanya di Penilaian tamu; hanya cache dan tampilan. Nama reviewer adalah data pribadi (UU PDP): dasar hukum dan masa simpan **ASUMSI**, perlu telaah. | policies. PDP: **ASUMSI** |
| Balasan otomatis / AI | Kami tidak boleh "automate or trigger review replies ... without the user's prior specific and express consent". Draf AI yang ditinjau dan dikirim owner satu per satu memenuhi syarat; balasan otomatis tidak. | policies. Apakah satu persetujuan umum cukup: **ASUMSI** (anggap tidak) |
| Imbalan dan review gating | Merchant tidak boleh "offer incentives" untuk ulasan, dan tidak boleh "discourage or prohibit negative reviews, or selectively solicit positive reviews from customers". Mengajak hanya tamu 4-5 melanggar bunyi kalimat terakhir; karena itu #778 mengubah bawaan Langkah 1 menjadi "semua yang menilai" (keputusan owner 3 Nov 2026; ADR-094 diusulkan di PR itu dan baru berlaku setelah merge) dan "4-5 saja" hanya pilihan per merchant dengan peringatan. Ajakan yang mewakili "a genuine experience" tanpa imbalan boleh. | support.google.com/contributionpolicy/answer/7400114 |
| Dampak ke Penilaian tamu | Ulasan Google bersama penilaian internal berarti dua sumber dengan aturan simpan berbeda (30 hari vs tanpa batas); ulasan Google tidak boleh dihitung ke rata-rata nilai Servana. Kolom "Ajakan ulasan" (Langkah 1) tidak berubah. | Penalaran dari kebijakan; bukan klaim Google |

## Risiko

1. **Persetujuan proyek** tidak di tangan kami, dan merchant tanpa GBP berumur 60 hari dan situs web terdaftar tidak memenuhi syarat; tanpa itu tidak ada integrasi. Satu proyek dipakai semua merchant (**ASUMSI** bahwa satu proyek Servana boleh melayani semua merchant; belum terbukti, lihat dua kalimat di bawah), jadi pelanggaran satu merchant bisa mematikan semuanya.
2. **Review gating pada Langkah 1** tetap risiko bila merchant memilih "4-5 saja", terlepas dari API. Bawaan menjadi "semua" setelah #778 merge (ADR-094).
3. **Satu proyek untuk semua merchant: ASUMSI, bertentangan di permukaan.** Policies, bagian "Automated use of your Business Profile project", menyatakan: "Any automatic or programmatic use of Business Profile by agencies or end-clients requires them to use their own Business Profile project." Bagian "Supplemental Business Profile projects" (di bawah "Prohibited practices") menyatakan: "If you provide the Business Profile APIs to end-clients or other third-party clients, you cannot require them to apply for their own Business Profile project" (kalimat lanjutannya: Google menolak permohonan proyek tambahan dari klien akhir). Catatan "This policy doesn't restrict your own use" melindungi pemakaian oleh kami sendiri, tetapi apakah Servana, yang bertindak atas nama merchant lewat login OAuth mereka, dihitung "pemakaian sendiri" atau "pemakaian oleh klien akhir" tidak dijawab halaman itu. **Harus dipastikan ke Google secara tertulis sebelum Langkah 2 dibangun.**
4. **Pemberitahuan 48 jam.** Perubahan apa pun atas akun klien (contoh di policies: menambah manager baru) wajib diberitahukan ke klien dalam 48 jam: "provide notice to the end-client of the change within 48 hours after the change is made." Tidak berlaku untuk membalas ulasan; berlaku bila nanti Servana menambah manager atau memutus akun.
5. **Penyimpanan 30 hari** bertabrakan dengan gagasan "kotak ulasan" yang permanen.
6. **Dukungan:** token yang kedaluwarsa atau dicabut merchant harus ditangani (sambungkan ulang), seperti nomor WhatsApp terputus.

## Alternatif yang sudah ada

Tautan ulasan (Langkah 1) memberi nilai utama, ulasan bertambah, tanpa akses API, tanpa menyimpan data Google, dan tanpa persetujuan. Owner tetap membaca dan membalas ulasan di aplikasi Google Business Profile.

## Perkiraan pekerjaan bila dibangun (kasar, **ASUMSI**)

| Bagian | Isi | Perkiraan |
| --- | --- | --- |
| 0. Prasyarat | Pastikan GBP Nostro terverifikasi dan aktif 60+ hari dengan situs web terdaftar, ajukan akses proyek, cek kuota 300 QPM, uji dengan satu lokasi Nostro | menunggu 60 hari bila GBP belum cukup umur, ditambah waktu proses Google (**ASUMSI**); 0,5 hari kami |
| 1. Sambung akun | OAuth per merchant, token terenkripsi, pilih lokasi per cabang, putus sambungan, status "perlu sambung ulang" | 3 sampai 4 hari |
| 2. Baca ulasan | Tarik berkala, cache maksimal 30 hari, tampil di tab terpisah dari nilai internal | 2 sampai 3 hari |
| 3. Balasan | Draf AI (lewat seam `src/server/ai`), tinjau dan kirim owner, catat persetujuan dan pemberitahuan | 3 sampai 4 hari |
| 4. Tes dan penyiapan | Tes dengan klien Google palsu, telaah PDP, QA | 2 sampai 3 hari |

## Yang perlu diputuskan (PM CRM dan owner)

1. Bangun, tunda, atau tetap tautan saja (rekomendasi: tunda).
2. Telaah PDP untuk nama reviewer dan token.
3. ("Ajak siapa" di Langkah 1 sudah diputuskan owner: semua.)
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
