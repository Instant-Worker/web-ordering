# PRD WhatsApp Business API resmi (WABA-00)

Status: rencana untuk nanti, ditunda (owner, 11 Nov 2026: OpenWA tetap dipakai sementara karena belum ada anggaran untuk biaya per pesan WhatsApp resmi). Issue #1240. Hanya dokumen: tidak ada kode, tidak ada migrasi. Adapter ditulis setelah owner menjawab bagian 9 dan nomor serta template disetujui Meta. Keputusan arsitektur butuh ADR sebelum kode (nomor dicek ulang saat itu).

Sumber: `evaluasi-chatwoot-live-chat.md` bagian 8 dan 9, dan kode di `main`. Hal yang tidak saya verifikasi ke halaman resmi Meta atau penyedia ditandai **(verifikasi)**. Angka biaya berasal dari sumber kedua dan wajib dicek ke tarif Meta sebelum dipakai untuk anggaran. Desain: tidak ada layar baru di irisan ini, jadi tidak ada tautan Figcraft.

## 1. Ringkasan

OpenWA menjalankan WhatsApp Web di akun biasa (ADR-073). Berkas `crm/providers/openwa.ts` sendiri menulis bahwa WhatsApp bisa memblokir nomor yang mengirim seperti bot. Untuk pesan yang harus sampai ke HP tamu (OTP, struk, status pesanan, ringkasan owner, promo), jalur yang aman adalah WhatsApp Business Platform (Cloud API) resmi. Dokumen ini memuat apa yang harus dikerjakan owner, dokumen yang disiapkan, template yang diajukan, biaya, dan rancangan adapter. Percakapan (Kak Servi, pesan masuk) tidak wajib pindah: balasan dalam 24 jam setelah tamu menulis boleh teks bebas.

Rekomendasi:

1. Mulai pendaftaran sekarang. Persetujuan Meta dan verifikasi bisnis adalah bagian paling lama, dan dokumennya sama dengan legalitas payment gateway.
2. **Cloud API langsung dari Meta** untuk nomor Servana. BSP hanya bila owner ingin faktur rupiah dan dukungan berbahasa Indonesia (bagian 3).
3. Pakai **nomor baru** untuk Cloud API, bukan nomor +62 878-9774-7283 yang sekarang di OpenWA (bagian 4, langkah 3).
4. Adapter baru berdiri di balik `MessageSender`, dipilih per saluran lewat `whatsapp_channels.provider`. OpenWA tetap jalan sampai semua jenis pesan punya template (bagian 8).

## 2. Ruang lingkup

Termasuk: checklist owner, dokumen legal, template, catatan biaya, desain adapter, urutan PR.

Tidak termasuk: kode adapter, migrasi, tombol atau layar Studio, kotak masuk staf untuk chat web (owner meminta bagian ini tidak dikerjakan, 11 Nov 2026), WhatsApp per merchant lewat Embedded Signup (fase lanjutan, bagian 8).

## 3. Meta Cloud API langsung atau lewat BSP

| | Cloud API langsung (Meta) | BSP (Qontak/Mekari, 360dialog, Gupshup, Infobip, Twilio, YCloud, dan lain-lain) |
| --- | --- | --- |
| Biaya pesan | Tarif Meta, tanpa tambahan | Tarif Meta yang sama **(verifikasi)**, ditambah biaya langganan atau markup BSP |
| Pembayaran | Kartu atau jalur tagihan Meta; mata uang dan faktur **(verifikasi, apakah IDR dan faktur untuk PT)** | Biasanya faktur rupiah dari BSP, mungkin dengan PPN |
| Kendali | Penuh: token, webhook, template lewat API milik kita | Lewat API BSP; sebagian BSP meneruskan Cloud API apa adanya **(verifikasi per BSP)**, sebagian punya API sendiri |
| Dukungan | Forum dan tiket Meta, bahasa Inggris | Dukungan lokal, bisa bahasa Indonesia |
| Verifikasi bisnis | Kita sendiri di Meta Business Manager | BSP membantu, hasilnya tetap akun Meta kita |
| Ganti penyedia | Tidak perlu | Pindah BSP berarti pindah WABA atau minta transfer **(verifikasi)** |
| Banyak merchant nanti | Servana jadi Tech Provider dengan Embedded Signup **(verifikasi syarat)** | BSP biasanya sudah menyediakan |
| Sesuai kode kita | Ya: tim sudah menulis dan membuang adapter Meta serta Qontak (ADR-073) | Qontak pernah dipakai |

Saran: Cloud API langsung. Servana tidak punya agen di antara kita dan Meta, dan adapter tetap sama bila nanti pindah ke BSP yang meneruskan Cloud API. Pertimbangkan BSP bila (a) owner ingin faktur rupiah dan PPN dari penyedia lokal, atau (b) verifikasi bisnis tersangkut dan perlu pendamping. Keputusan ada di owner (bagian 9).

## 4. Checklist untuk owner

Urutannya berurutan; langkah 1 dan 2 bisa paralel dengan legalitas payment gateway.

1. [ ] **Siapkan dokumen PT** (bagian 5). Pastikan nama di semua dokumen sama persis dengan nama di Meta.
2. [ ] **Buat atau rapikan akun Meta Business** (Business Manager) atas nama PT. Sakina Sejahtera Sentosa, dengan admin yang memegang 2FA. Jangan pakai akun pribadi staf sebagai satu-satunya admin.
3. [ ] **Putuskan nomor.** Nomor untuk Cloud API tidak boleh sedang terdaftar di aplikasi WhatsApp biasa, kecuali memakai mode koeksistensi aplikasi Business **(verifikasi tersedia di Indonesia dan batasannya)**. Nomor Servana sekarang (+62 878-9774-7283) masih jalan di OpenWA, dan memindahkannya mengakhiri OpenWA di nomor itu serta bisa menghapus riwayat obrolannya. Saran: nomor baru khusus resmi, OpenWA tetap di nomor lama selama masa peralihan. Nomor harus bisa menerima SMS atau panggilan untuk kode verifikasi.
4. [ ] **Buat aplikasi di Meta for Developers** (tipe Business), hubungkan ke akun Business, tambahkan produk WhatsApp.
5. [ ] **Ajukan verifikasi bisnis** di Business Manager (Security Center) dengan dokumen bagian 5. Waktu proses beragam, dari hari sampai minggu **(verifikasi)**.
6. [ ] **Buat WhatsApp Business Account (WABA) dan daftarkan nomor.** Isi nama tampilan (display name) yang sesuai merek, misalnya "Servana". Display name juga ditinjau Meta dan harus cocok dengan nama bisnis atau situs.
7. [ ] **Pasang metode pembayaran** di WABA. Tanpa ini template berbayar tidak terkirim **(verifikasi syarat dan mata uang)**.
8. [ ] **Buat System User dan token akses permanen** dengan izin `whatsapp_business_messaging` dan `whatsapp_business_management`. Token, App Secret, dan verify token webhook **disimpan di Coolify (environment secrets) saja**: tidak di chat, GitHub, atau dokumen ini. Nama variabel ada di bagian 7.5.
9. [ ] **Ajukan template** di WhatsApp Manager (bagian 6), mulai dari OTP dan struk. Setiap template ditinjau Meta, biasanya menit sampai 24 jam **(verifikasi)**.
10. [ ] **Isi profil bisnis**: logo, deskripsi, alamat, situs `servana.id`, email. Profil lengkap membantu kualitas nomor dan lolos tinjauan.
11. [ ] **Setujui kebijakan** WhatsApp Business dan Commerce. Baca bagian tentang asisten AI dan bot: Meta membatasi chatbot serba-guna, sedangkan asisten khusus bisnis seperti Kak Servi seharusnya boleh **(verifikasi kebijakan terbaru dan apakah teks pembuka yang menyebut "asisten AI" cukup)**.
12. [ ] **Kabari engineering** bahwa WABA ID, Phone Number ID, dan secret sudah ada di Coolify. Webhook diarahkan ke URL di `servana.id` yang disiapkan di PR adapter (bagian 7.4). Uji kirim ke nomor uji owner (`087832132821`).
13. [ ] **Tetapkan batas** yang dipakai Meta: tingkat pesan awal (mulai 250 penerima unik per 24 jam sebelum verifikasi, naik bertahap **(verifikasi angka)**) dan peringkat kualitas nomor. Promo ke banyak tamu hanya setelah tingkat naik.

## 5. Dokumen verifikasi bisnis (PT. Sakina Sejahtera Sentosa)

Meta menerima beberapa jenis bukti; daftar pasti berbeda per negara **(verifikasi di Business Manager, Security Center)**. Siapkan semuanya, pindai jelas, nama dan alamat konsisten.

| Dokumen | Keterangan |
| --- | --- |
| Akta pendirian dan SK Kemenkumham | Bukti badan hukum |
| NIB (Nomor Induk Berusaha) | Dari OSS; menunjukkan KBLI |
| NPWP badan | Nama dan alamat sama dengan akta |
| Bukti alamat usaha | SKDU, kontrak sewa, atau tagihan listrik atas nama PT. **Alamat usaha belum ada di catatan proyek; owner perlu menyediakannya** (juga dibutuhkan untuk landing page dan payment gateway) |
| KTP penanggung jawab dan identitas admin Meta | Kadang diminta untuk verifikasi admin |
| Situs web resmi | `servana.id` yang memuat nama PT, alamat, dan kontak; nama di situs harus cocok dengan Meta |
| Domain email | Email di domain perusahaan untuk verifikasi domain **(verifikasi, tidak selalu wajib)** |
| Verifikasi domain di Meta | Rekam DNS TXT atau berkas meta di `servana.id`; ini pekerjaan engineering, bukan dokumen |

Catatan: nama di akta, NIB, NPWP, situs, dan Meta harus sama. Selisih penulisan ("PT." vs "PT", singkatan) adalah penyebab penolakan yang umum **(verifikasi)**.

## 6. Template pesan

Aturan: pesan ke tamu di luar jendela 24 jam sejak pesan terakhir tamu harus memakai template yang disetujui Meta. Di dalam jendela, teks bebas boleh, jadi balasan Kak Servi dan kata kunci (POIN, STEMPEL, BANTUAN) tidak butuh template. Tiga kategori yang dipakai: Authentication, Utility, Marketing. Kategori ditentukan Meta dan bisa diubah ke Marketing bila isi dianggap promosi **(verifikasi)**.

Bahasa Indonesia (`id`). Teks mengikuti `docs/CONTENT_STANDARDS.md` ("cabang", bukan "toko"). Draf di bawah adalah usulan; ejaan akhir diperiksa PM CRM sebelum diajukan. Variabel `{{n}}` tidak boleh di awal atau akhir teks dan tidak boleh berdampingan tanpa teks di antaranya **(verifikasi aturan terbaru)**.

| # | Nama template (usulan) | Kategori | Fungsi | Pengganti OpenWA |
| --- | --- | --- | --- | --- |
| T1 | `kode_verifikasi` | Authentication | OTP tamu dan kode Counter | `otpText` |
| T2 | `struk_pesanan` | Utility | Struk digital setelah bayar | `receipts.ts` |
| T3 | `status_pesanan` | Utility | Pesanan diterima, siap diambil, dibatalkan | status pesanan (belum ada pengirim WA) |
| T4 | `ringkasan_harian_owner` | Utility **(verifikasi, mungkin Marketing)** | Ringkasan harian ke owner | `owner-summary/` |
| T5 | `promo_umum` | Marketing | Promo CRM | `messaging.ts` |
| T6 | `ulang_tahun` | Marketing | Ucapan dan voucher | otomasi ulang tahun |
| T7 | `undangan_ulasan` | Marketing | Ajak ulasan Google (hanya tamu puas, 4 sampai 5 bintang) | `review-invite.ts` |

Tahap awal hanya T1, T2, T3. T4 ke T7 menyusul setelah tingkat pesan dan biaya jelas.

### T1 `kode_verifikasi` (Authentication)

Format authentication ditentukan Meta: isi tetap, satu variabel kode, tombol "Salin kode" dan masa berlaku. Kita tidak mengisi kalimat sendiri; kalimat peringatan "jangan berikan ke siapa pun" ikut format Meta. Teks khusus kode Counter (`counter` di `otp`) tidak bisa dibawakan format ini; pesan Counter memakai Utility T1b atau tetap OpenWA sampai ada keputusan **(keputusan owner, bagian 9)**.

### T2 `struk_pesanan` (Utility)

> Terima kasih sudah memesan di {{1}}. Pesanan {{2}} sebesar {{3}} sudah kami terima. Struk lengkap ada di {{4}}.

Variabel: nama cabang, nomor pesanan, total (rupiah utuh yang sudah diformat di sisi kita, misal `Rp45.000`), tautan struk. Isi struk lengkap tetap di halaman tautan, bukan di pesan.

### T3 `status_pesanan` (Utility)

> Pesanan {{1}} di {{2}} sudah siap. Tunjukkan nomor pesanan ini di kasir.

Satu template per status agar kategorinya tetap Utility: `pesanan_siap`, `pesanan_dibatalkan`, dan seterusnya. Isi dan statusnya mengikuti status pesanan yang ada; template tidak mengarang janji waktu.

### T4 sampai T7

Draf teks ditulis di PR T4 sampai T7, bukan sekarang, karena bergantung pada keputusan biaya dan batas harian. Aturan yang sudah ada tetap berlaku: izin promo, BERHENTI (cabut izin dalam 30 hari dari semua cabang bila ke nomor Servana), jendela 09 sampai 20, undangan ulasan hanya tamu puas.

### Sebelum diajukan

- Contoh isi variabel wajib diisi saat mengajukan; pakai contoh yang jelas fiktif dan bukan data tamu nyata.
- Tombol berhenti (quick reply "Berhenti") untuk template marketing, selaras dengan BERHENTI sekarang.
- Satu template, satu bahasa, satu tujuan. Template yang ditolak diubah, tidak diajukan ulang tanpa perubahan.

## 7. Rancangan adapter

Tidak ada kode di PR ini. Rancangan menjaga aturan yang sudah ada: tidak ada UI atau kode domain yang tahu penyedia, semua pesan keluar lewat `chooseSender` (satu pintu, ADR-091), dan adapter diuji sebelum dipakai.

### 7.1 Yang sudah ada dan dipakai ulang

- `MessageSender` dan `OutgoingMessage` di `src/server/crm/sender.ts`. `OutgoingMessage` sudah membawa `providerTemplateName`, `variables`, dan `providerVariables` (sisa adapter Qontak/Meta), `ProviderNotConfigured` untuk "template belum diatur", dan `ProviderError.retryable`.
- `chooseSender` (`src/server/whatsapp/choose-sender.ts`) memilih nomor: milik merchant bila aktif, kalau tidak nomor Servana. Hari ini ia membuat `OpenWaWhatsAppSender` langsung (baris 111) dan `tests/wa-single-exit` menjaga itu satu-satunya jalan.
- `whatsapp_channels.provider` (migrasi 0114) dengan `CHECK (provider IN ('openwa'))`, dan `WaSessionProvider` (`session-provider.ts`) untuk siklus sesi.
- Router masuk satu pintu (`whatsapp/inbound/router.ts`) dan `InboundWhatsAppMessage` (`providers/whatsapp-inbound.ts`).

### 7.2 Antarmuka

Tidak ada antarmuka baru untuk kirim: `MessageSender` sudah cukup. Dua tambahan kecil:

1. **Pembuat sender per penyedia.** Satu fungsi `senderFor(channel row, env, transport)` di `whatsapp/` memilih `OpenWaWhatsAppSender` atau `CloudApiWhatsAppSender` dari `channel.provider`. `chooseSender` memanggilnya, bukan `new OpenWaWhatsAppSender`. Pembatas `wa-single-exit` diperbarui bahwa `senderFor` yang satu-satunya membangun sender.
2. **Jendela layanan.** Cloud API menuntut template di luar jendela 24 jam. `OutgoingMessage` mendapat satu bidang `replyWindow: "open" | "closed"` yang diisi pemanggil bila ia balasan atas pesan masuk (`keyword_reply`, `order_reply`). Aturan sender: `open` boleh teks bebas; `closed` atau tidak diketahui harus memakai template, dan bila template belum diatur melempar `ProviderNotConfigured` (pesan tetap antre, perilaku yang sudah ada).

### 7.3 `CloudApiWhatsAppSender`

- Kirim: `POST https://graph.facebook.com/<versi>/<phone-number-id>/messages` dengan `Authorization: Bearer <token>`. Versi Graph API dipin di satu konstanta dan dicek berkala **(verifikasi versi aktif)**.
- Template: `{ type: "template", template: { name, language: { code: "id" }, components: [body parameters dari providerVariables] } }`. OTP memakai komponen tombol salin kode.
- Teks bebas: `{ type: "text", text: { body } }` hanya saat `replyWindow` terbuka.
- Gambar (`message.image`, buku menu): `{ type: "image", image: { link, caption } }` di dalam jendela; di luar jendela dikirim sebagai template dengan header gambar atau sebagai teks tanpa gambar.
- Nomor: `to` berupa digit dengan kode negara tanpa tanda plus; `openWaChatId` punya normalisasi 08xx ke 628xx yang dipindah ke pembantu bersama.
- Jawaban sukses membawa `messages[0].id` (wamid): disimpan sebagai `providerMessageId`. `cost` dari Meta tidak dikembalikan per pesan; biaya dihitung dari kategori template lewat tabel tarif di konfigurasi **(verifikasi: laporan penagihan Meta)**.
- Galat: `ProviderError` dengan `retryable` dari kode status dan kode galat Meta (nomor tidak di WhatsApp, template ditolak atau dijeda, batas tingkat pesan, token kedaluwarsa). Token salah tidak dicoba ulang. Isi galat dan log lewat `scrubSecrets`/`providerLog` yang sudah ada; token dan nomor tidak masuk log.

### 7.4 Webhook masuk dan status

- Rute baru `GET/POST /api/whatsapp/cloud/inbound` di `servana.id`. `GET` menjawab tantangan verifikasi Meta dengan verify token. `POST` memeriksa `X-Hub-Signature-256` (HMAC-SHA256 isi mentah dengan App Secret) sebelum membaca apa pun; tanpa tanda tangan sah jawab 401 tanpa isi.
- Pesan masuk diubah ke `InboundWhatsAppMessage` dan masuk router yang sama (BERHENTI, POIN, STEMPEL, order WA, Kak Servi). Penyamaran isi pesan di `redactWhatsAppInbound` berlaku sama. `channelId` diisi dari `phone_number_id` yang dipetakan ke `whatsapp_channels`.
- **Status pengiriman** (`sent`, `delivered`, `read`, `failed`) adalah hal baru: OpenWA hanya mengatakan "diserahkan ke sesi". Status disimpan pada `crm_messages` (kolom `status_checked_at` dan `status_checks` sudah ada namun tidak dipakai sejak ADR-035 diamendemen) dan galat `failed` mengubah pesan menjadi gagal dengan alasan. Jangan menandai "terkirim" dari jawaban API saja untuk OTP.
- Idempotensi webhook: wamid (id pesan masuk dan id status) dikunci unik; kiriman ulang dari Meta tidak memproses dua kali (aturan CLAUDE.md untuk webhook).

### 7.5 Konfigurasi dan rahasia

Nama variabel (nilai hanya di Coolify, tidak pernah di repo atau chat): `WABA_CLOUD_ACCESS_TOKEN`, `WABA_CLOUD_APP_SECRET`, `WABA_CLOUD_VERIFY_TOKEN`, `WABA_CLOUD_API_VERSION`. WABA ID dan Phone Number ID bukan rahasia dan disimpan per saluran di `whatsapp_channels` (kolom baru), bukan env, supaya nomor merchant nanti sejalan. Nama final ditetapkan di ADR.

### 7.6 Data (migrasi nanti, butuh kartu owner)

- `whatsapp_channels.provider` menerima `'cloud_api'`; kolom `waba_id`, `phone_number_id`. Constraint nomor unik tetap.
- Tabel `wa_templates` per merchant atau global: `kind` (`otp`, `receipt`, `order_status`, …), `provider_name`, `language`, `category`, `status` (`draft`, `submitted`, `approved`, `rejected`, `paused`), `variables` berurutan. Pengirim hanya memakai template berstatus `approved`.
- Kunci pesan masuk dan status (wamid) unik.

### 7.7 Pengaman yang tetap dan yang berubah

| Hari ini (OpenWA) | Dengan Cloud API |
| --- | --- |
| Batas 200 per hari, jendela 09 sampai 20, jeda acak (ADR-071) | Dipertahankan untuk marketing sebagai kendali biaya dan kualitas; angkanya diatur ulang ke tingkat pesan Meta dan anggaran |
| Jeda otomatis saat sesi bermasalah | Diganti pemantauan peringkat kualitas dan status nomor dari webhook (`phone_number_quality_update`) |
| BERHENTI cabut izin | Tidak berubah; ditambah tombol balas cepat di template marketing |
| Sesi QR, `WaSessionProvider` | Tidak ada QR. Nomor didaftarkan di Meta; sesi tidak ada. Studio menampilkan status dari Meta |
| Tidak ada idempotency key di Meta | Dedup di sisi kita: id `crm_messages` dicatat sebelum kirim; pada timeout tanpa jawaban pesan ditandai "tidak pasti" dan tidak dikirim ulang otomatis untuk OTP (OTP baru diminta tamu) |

### 7.8 Pengujian yang ditulis bersama adapter

- Pemetaan `OutgoingMessage` ke badan permintaan: teks, template dengan variabel berurutan, OTP dengan tombol, gambar, nomor 08xx dan +62.
- Aturan jendela: `open` teks bebas; `closed` tanpa template melempar `ProviderNotConfigured`; template belum `approved` tidak dipakai.
- Galat Meta ke `retryable`: 429 dan 5xx dicoba ulang, token salah dan nomor tidak valid tidak.
- Tanda tangan webhook: sah, salah, hilang, isi diubah; tantangan verifikasi; kiriman ganda.
- Status `failed` mengubah pesan menjadi gagal; `delivered` tidak mengubah yang sudah `failed`.
- Log tidak memuat token, kode OTP, atau isi pesan masuk (uji redaksi yang sudah ada diperluas).
- Pembatas satu pintu: tidak ada `new CloudApiWhatsAppSender` di luar `senderFor`.

## 8. Biaya (semua **verifikasi** ke tarif Meta sebelum anggaran)

Meta memakai harga per pesan sejak 1 Juli 2025. Angka di bawah dari sumber kedua dan saling bertentangan di beberapa hal; satu-satunya yang boleh dipakai adalah halaman tarif Meta untuk Indonesia (rupiah).

| Kategori | Angka yang saya temukan (Indonesia) | Catatan |
| --- | --- | --- |
| Marketing | sekitar Rp586 per pesan **(verifikasi)** | Sumber: [ChatMaxima](https://chatmaxima.com/whatsapp-api-pricing/indonesia/) dan [kartu tarif Gupshup Jan 2026](https://www.gupshup.ai/resources/wp-content/uploads/2025/12/IDR_Jan2026.pdf) menunjukkan angka yang sama |
| Utility | sekitar Rp357 per pesan **(verifikasi)**; gratis di dalam jendela layanan menurut sebagian sumber | Sumber berbeda soal perubahan per 1 Okt 2026 |
| Authentication | sekitar Rp357 per pesan **(verifikasi)**; angka berbeda untuk pengirim internasional | OTP |
| Service (balasan dalam jendela 24 jam) | gratis menurut sebagian sumber **(verifikasi)** | Balasan Kak Servi dan kata kunci |
| BSP | biaya langganan atau markup, beragam | Tidak ada bila langsung ke Meta |

Perkiraan untuk anggaran, setelah tarif dikonfirmasi: biaya per bulan = jumlah pesan per kategori × tarif. Contoh perhitungan, bukan prakiraan: 1.000 OTP + 3.000 struk + 3.000 status = 7.000 pesan non-marketing, dan 200 promo per hari × 30 = 6.000 pesan marketing. Hasilnya dihitung di PR adapter dengan tarif yang dikonfirmasi. Pembaruan: bandingkan dengan biaya OpenWA (server sendiri, tanpa biaya per pesan, tetapi risiko blokir nomor).

Dua pengurang biaya yang sudah ada: struk dan OTP punya cadangan email dan layar; dan balasan atas pesan tamu tetap gratis di dalam jendela.

## 9. Pertanyaan terbuka untuk owner

1. Cloud API langsung atau BSP (bagian 3)? Bila BSP, penyedia mana?
2. Nomor baru untuk jalur resmi, atau memindahkan +62 878-9774-7283 dan mengakhiri OpenWA di nomor itu (bagian 4, langkah 3)?
3. Siapa pemegang akun Meta Business dan 2FA, dan siapa menandatangani verifikasi PT?
4. Alamat usaha PT. Sakina Sejahtera Sentosa, untuk verifikasi, landing page, dan payment gateway.
5. Anggaran WhatsApp resmi per bulan dan kebijakan promo: tetap 200 per hari per nomor atau disesuaikan biaya?
6. Kode Counter untuk kasir (T1b): pindah ke Utility atau tetap lewat OpenWA sampai selesai?
7. Per merchant: nomor sendiri lewat Embedded Signup (Servana jadi Tech Provider) atau semua lewat nomor Servana? Keputusan Fase 2 CRM menyebut nomor per merchant lewat OpenWA nanti; apakah ini diganti?

## 10. Urutan kerja

| Kartu | Isi | Bergantung pada |
| --- | --- | --- |
| WABA-00 | Dokumen ini (PR ini) | - |
| WABA-01 | Owner: langkah 1 sampai 11 di bagian 4 (bukan PR) | Jawaban bagian 9 |
| WABA-02 | ADR dan migrasi 0171+ (`provider`, `waba_id`, `phone_number_id`, `wa_templates`); butuh kartu owner untuk migrasi | WABA-01 selesai sebagian |
| WABA-03 | `CloudApiWhatsAppSender` dan `senderFor` dengan uji bagian 7.8, hanya OTP (T1) | WABA-02, template T1 disetujui |
| WABA-04 | Webhook masuk dan status pengiriman | WABA-03 |
| WABA-05 | Struk (T2) dan status pesanan (T3) | WABA-03, WABA-04 |
| WABA-06 | Ringkasan owner, lalu promo dan ulang tahun (T4 sampai T7) dengan batas dan anggaran baru | WABA-05, tarif dikonfirmasi |
| WABA-07 | Matikan OpenWA per jenis pesan; hapus kode OpenWA setelah semua jenis jalan (aturan: kode mati dihapus) | WABA-06 |

Jadwal bergantung pada persetujuan Meta, bukan pada kode.

## 11. Risiko

1. Verifikasi bisnis ditolak karena nama atau alamat tidak sama antar dokumen. Mitigasi: periksa silang sebelum mengajukan.
2. Template ditolak atau dikategorikan ulang ke Marketing (biaya naik). Mitigasi: teks netral, satu tujuan, contoh jelas.
3. Kebijakan Meta tentang chatbot membatasi Kak Servi di WhatsApp. Mitigasi: baca kebijakan terbaru sebelum mengaktifkan; Kak Servi web tidak terpengaruh.
4. Nomor baru berperingkat rendah bila promo terlalu cepat. Mitigasi: naikkan volume bertahap, kirim hanya ke tamu berizin.
5. Dobel kirim OTP saat timeout (tidak ada idempotency key). Mitigasi: bagian 7.7.
6. Data tamu diproses Meta di luar negeri; selaras dengan pertanyaan UU PDP yang sudah terbuka untuk PostHog. Mitigasi: tinjauan hukum, daftar sub-pemroses.
7. Token bocor. Mitigasi: hanya di Coolify, rotasi bila terlihat di log atau chat, uji bahwa log tidak memuatnya.

## 12. Cara memperbarui dan riwayat

Perbarui kartu WABA bersama `docs/ROADMAP.md` setiap PR dibuka, digabung, atau keputusan berubah. Setiap angka bertanda **(verifikasi)** diganti dengan sumber resmi dan tanggal cek.

| Tanggal | Perubahan |
| --- | --- |
| 11 Nov 2026 | Dokumen pertama (issue #1240). Tanpa kode. |
| 11 Nov 2026 | Owner: tetap OpenWA sementara karena belum ada anggaran biaya per pesan. Rencana disimpan; tidak ada adapter, registri template, atau pemilihan BSP sekarang. Dibuka lagi bila anggaran ada atau OpenWA terkena pembatasan (urgensi bagian 4 langkah 3 dan pertanyaan 5 di bagian 9). |
