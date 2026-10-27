# Roadmap Servana: dari awal sampai akhir, progres, dan cara melanjutkan

Status per **27 Oktober 2026** (main di `494fe6c1`, merge #616). Dokumen ini ditulis supaya agent lain (Claude, Codex, Hermes) dan owner bisa melihat seluruh roadmap di satu tempat, tahu posisi pekerjaan sekarang, dan bisa melanjutkan tanpa bertanya ulang.

Perbarui dokumen ini setiap kali sebuah tahap selesai atau rencana berubah. Keputusan arsitektur tetap ditulis di `docs/DECISIONS.md`; dokumen ini hanya merangkum dan menunjuk ke sana.

## 1. Ringkasan satu menit

- **Produk:** Servana punya tiga layanan. Servana Order (tamu memesan lewat QR meja, QR bawa pulang, atau e-menu), Servana Studio (merchant mengatur menu, cabang, uang, dan CRM), dan Servana Counter (aplikasi kasir Android). Merchant pertama: Nostro Cafe, memakai ESB POS.
- **Belum diluncurkan.** Belum ada cabang aktif yang melayani tamu sungguhan. Production: https://servana.jamalullail.id (Coolify, app `servana`).
- **Sudah selesai:** fondasi Order/Studio/Counter, pembayaran Midtrans Snap, CRM sederhana, dan hampir semua Fase 1 PRD "uang terlihat". Total 272 PR sudah di-merge ke main.
- **Sedang berhenti:** owner meminta "stop dulu" pada 21 Okt 2026 22:40 UTC. Dua PR masih terbuka (#609, #610) dengan pekerjaan yang belum selesai. Keduanya menunggu owner bilang lanjut.
- **Berikutnya:** selesaikan #609 dan #610, uji persona putaran 2, QA putaran 3, uji email setelah kuota Resend pulih, lalu Fase 2.

## 2. Sumber yang menjadi dasar

| Apa                                                        | Di mana                                                                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| PRD (riset 1000 persona, **simulasi**, bukan survei nyata) | https://claude.ai/code/artifact/347eae1f-61ac-4e04-ac27-7f79ec796a56, file di `/mnt/project-files/servana-prd/`     |
| Keputusan roadmap PRD (mis. ojol keluar dari Fase 2)       | `/mnt/project-files/servana-prd/keputusan-roadmap.md`                                                               |
| Peta layanan end-to-end                                    | https://claude.ai/artifact/HpiUAULP8zJa6Myn7x3oW1                                                                   |
| Rencana CRM                                                | `/mnt/project-files/servana-crm/` (`01` peta fitur, `02` UI CRM mudah, `03` tambahan dari riset, `04` OpenWA saja)  |
| Desain UI/UX                                               | Canvas https://claude.ai/artifact/GxmRSsp7kX9PsuTe5gauYR, spesifikasi `/mnt/project-files/servana-design/README.md` |
| Daftar flow dan kasus uji QA                               | `/mnt/project-files/servana-qa/flow/00-daftar-flow.md`, laporan di `/mnt/project-files/servana-qa/laporan/`         |
| Pihak ketiga dan kredensial (tanpa nilai rahasia)          | `/mnt/project-files/servana-integrasi/01-daftar-pihak-ketiga.md`                                                    |
| Keputusan arsitektur (ADR)                                 | `docs/DECISIONS.md` (terakhir ADR-077)                                                                              |
| Rencana per issue                                          | `docs/plans/`                                                                                                       |
| Standar kerja tim                                          | `docs/principles/` (ADR-037), skill `.claude/skills/`                                                               |
| Istilah                                                    | `docs/GLOSSARY.md`                                                                                                  |

## 3. Roadmap dari awal sampai akhir

Status: **Selesai** (kode di main, sudah diuji QA di prod), **Selesai, issue terbuka** (kode di main, issue belum ditutup atau masih ada sisa kecil), **Berjalan**, **Belum mulai**, **Dibatalkan**.

### Fase 0: Fondasi (September sampai pertengahan Oktober 2026)

| Bagian                                                                                     | Status               | Catatan                                                                                                  |
| ------------------------------------------------------------------------------------------ | -------------------- | -------------------------------------------------------------------------------------------------------- |
| Servana Order: menu tamu, kustomisasi bertingkat, keranjang, checkout, status pesanan live | Selesai              | Satu tangan di HP, ID default dengan pilihan EN, warna per merchant lewat `--brand-*`                    |
| Servana Studio: menu per cabang, cabang, meja dan QR, staf dan izin, pengaturan toko       | Selesai              | Navigasi: Hari ini, Menu, Cabang, Uang, Lainnya                                                          |
| Servana Counter: pesanan kasir, shift, cetak struk, offline lalu sinkron                   | Selesai              | Dipasangkan ke toko lewat kode                                                                           |
| Midtrans Snap (QRIS dan kanal Indonesia)                                                   | Selesai (#61)        | Status bayar hanya dari notifikasi Midtrans atau cek server; batas waktu 15 menit                        |
| ESB POS lewat adapter                                                                      | Berjalan dengan fake | Endpoint asli belum ada (#62, butuh dokumen API OMS dari ESB). Pesanan baru dikirim ke ESB setelah lunas |
| CRM dasar: member, poin, level, voucher, segmen, kampanye, ulasan tamu                     | Selesai (#63)        |                                                                                                          |
| Audit dan antrean perbaikan awal                                                           | Selesai              | #26, #46, #57 sampai #60                                                                                 |
| CI dan deploy otomatis                                                                     | Selesai              | Merge ke main membangun dan deploy (ADR-032); auto-merge ADR-060                                         |

### Fase 1 PRD: "uang terlihat" (epic #149)

| Issue | Isi                                                                                                        | Status                                                     |
| ----- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| #150  | Resep (BOM), stok bahan, food cost otomatis                                                                | Selesai                                                    |
| #151  | Laba rugi per cabang                                                                                       | Selesai                                                    |
| #152  | AI deteksi anomali kasir (void, diskon, refund, laci, selisih kas)                                         | Selesai                                                    |
| #153  | Ringkasan harian ke WhatsApp owner                                                                         | Selesai di kode; uji akhir menunggu owner (lihat bagian 5) |
| #154  | Satu alur bayar di kasir: tunai, EDC per terminal, QRIS                                                    | Selesai                                                    |
| #155  | Tambah dish dari HP kurang dari satu menit, dengan pratinjau tamu                                          | Selesai                                                    |
| #158  | PIN manajer untuk void, batal, diskon >20%; void setelah bayar dengan refund                               | Selesai, issue terbuka. Cek kriteria di issue lalu tutup   |
| #159  | Onboarding terpandu ("Ceritakan usaha", halaman `/admin/mulai`) dan pesanan uji yang tidak masuk pembukuan | Selesai, issue terbuka. Cek kriteria di issue lalu tutup   |
| #160  | Tambah cabang satu layar, meja dan QR per cabang, salin menu ke banyak cabang dengan undo                  | Selesai                                                    |
| #156  | Uji persona alur inti dan perbaikannya                                                                     | Putaran 1 (r1-baseline) selesai; **putaran 2 belum**       |
| #442  | Pesanan tamu yang dibayar di kasir baru masuk dapur, stok, dan ESB setelah lunas                           | Selesai di kode, issue terbuka                             |

Keputusan Fase 1 dari PM: cabang baru bawaan "bayar di kasir"; pesanan uji tidak masuk laporan, CRM, stok, dan ESB; refund QRIS manual; menu disalin dari satu ke banyak cabang; struk tidak memuat promo.

### CRM (thread PM CRM)

| Tahap | Issue                     | Isi                                                                                                                               | Status                                                                                                                                      |
| ----- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | #400                      | CRM sederhana: 5 tab (Ringkasan, Daftar pelanggan, Poin & hadiah, Kirim pesan, Penilaian tamu), setiap tugas paling banyak 5 klik | Selesai, lulus uji persona ulang di prod                                                                                                    |
| 2A    | #402                      | Struk digital WhatsApp di Order dan Counter                                                                                       | Selesai lewat #592, issue terbuka. Sisa: halaman struk bill meja (#598), Counter menampilkan jawaban struk baru (#603), temuan kecil (#595) |
| 2B    | #403                      | Kasir mencari pelanggan dan menukar poin atau voucher (kode WA atau QR member)                                                    | Selesai lewat #607 (21 Okt). Lanjutan: #608 lewat PR #610                                                                                   |
| 3     | #405                      | Kartu stempel digital (beli X gratis 1) sebagai mode program poin                                                                 | Selesai lewat #557, issue terbuka. Cek lalu tutup                                                                                           |
| 4     | #406                      | Ajak ulasan Google Maps dan kotak ulasan                                                                                          | Belum mulai, ikut Fase 2                                                                                                                    |
| -     | #535 / #539 / #540 / #605 | Email profesional (unsubscribe, suppression, template HTML, "Kirim tes"), promo lewat email                                       | Sebagian besar selesai (#546, #555, #565, #594). Promo email (#540, #605) belum. Uji email di prod menunggu kuota Resend                    |

Aturan CRM yang sudah diputuskan: paling banyak 1 promo per pelanggan per 7 hari (lintas kanal); promo WA anti-blokir: dikirim bertahap, maksimal 200 per hari, hanya pukul 09.00 sampai 20.00, berhenti sendiri bila banyak gagal; promo yang tertahan saat WA mati tidak dikirim belakangan. Tidak dibangun: kartu gosok baru, referral, membership berbayar, gift card, saldo.

### Integrasi pihak ketiga (thread INTEGRASI)

| Layanan                                                   | Status                                                                                                                  |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| OpenWA (satu-satunya penyedia WhatsApp, juga untuk promo) | Hidup. Pengirim +62 878-9774-7283. Qontak dan Meta sudah dihapus (#581, #591)                                           |
| Midtrans Snap                                             | Kode siap; setiap merchant memakai akun PG sendiri. Refund/cancel otomatis (#489 opsi B) perlu uji sandbox sebelum prod |
| Resend (email)                                            | Domain jamalullail.id. Kuota bulanan habis, pulih 24 Okt 2026 09:39 UTC kecuali owner upgrade                           |
| AI (Kenari, model Anthropic)                              | Hidup                                                                                                                   |
| ESB POS                                                   | Fake. Butuh dokumen API asli (#62)                                                                                      |
| Sentry, PostHog                                           | Hidup. Kunci PostHog untuk build prod: #258                                                                             |
| Xendit, Cashlez (kartu)                                   | Belum mulai, setelah Midtrans                                                                                           |

### Fase 2 PRD: "semua kanal" (belum mulai)

- Order lewat WhatsApp dengan agen AI. Pesan masuk dari sebuah nomor dianggap setara OTP, jadi tamu bisa melihat saldo dan menukar poin lewat WA.
- Rekonsiliasi pembayaran (QRIS dan bank dulu).
- Ulasan (CRM tahap 4, #406).
- Edit menu massal.
- Template tema.
- Laporan pajak PB1.
- Gerbang G2 tidak lagi menuntut akses API ojol.

### Fase 3 PRD: "jaringan besar" (belum mulai)

Prediksi produksi, dapur pusat, adapter ERP/akuntansi, API dan SSO, persetujuan menu, waralaba, KDS, kiosk.

### Dibatalkan atau ditunda

- Pesanan ojol di satu layar (owner, 18 Okt 2026). Tidak dikerjakan sampai owner memutuskan lain.
- Kartu gosok baru, referral, membership berbayar, gift card, saldo (riset CRM simulasi di bawah 10%).

## 4. Progres saat ini (27 Okt 2026)

### Penghentian sementara

Owner meminta "stop dulu" pada 21 Okt 2026 22:40 UTC. Sejak itu tidak ada push, merge, deploy, atau PR baru dari thread engineering, kecuali dokumen ini dan dua cabang WIP di bawah (atas permintaan owner 27 Okt untuk mendorong semuanya). **Jangan lanjutkan #609 dan #610 sebelum owner bilang lanjut.**

### PR yang masih terbuka

| PR   | Isi                                                                                                                                                                                     | Head       | Label                                  | Yang belum selesai                                                                                                                                                                                                                                                                            |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #610 | Nomor HP yang dicari kasir tetap menempel di pesanan sehingga dapat poin (Closes #608). Menambah perintah `order.customer_phone`, anomali `number_earn_repeat` (ambang 3), migrasi 0098 | `15baafd3` | review:changes-requested, do-not-merge | QA M1 (nomor yang sudah terbukti tidak boleh diganti tanpa bukti dari nomor baru); temuan mayor Hermes (`PosScreen` memegang `panelNumber` supaya "Simpan, bayar nanti" dan "Kirim ke meja" ikut membawanya); minor Hermes (shift mana yang memegang tanda perolehan, `ONLINE_PAYMENT_CHECK`) |
| #609 | Kumpulan temuan minor dari #601 (CRM, struk, Counter)                                                                                                                                   | `23960056` | review:changes-requested, do-not-merge | Perbaikan review Hermes 5607208183: `SPACE_BEFORE_DOT` di `src/lib/crm/style-text.ts` harus memakai `[ \t]` bukan `\s`, dan `SHORT_FORMS` diberi lookahead `CLAUSE_ENDS`; tabel uji semua akhiran kali variasi spasi; tepi di DECISIONS; minor kanal di `promo-actions.ts`                    |

Pekerjaan yang setengah jadi sudah di-push ke cabang terpisah supaya tidak hilang dan tidak mengganggu review PR:

| Cabang WIP                          | Lanjutan dari                              | Commit     | Keadaan                                                                                                              |
| ----------------------------------- | ------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------- |
| `claude/prd-phase-1-pun4sw-wip-610` | `claude/608-lookup-number-on-order` (#610) | `08f6b82d` | 25 file, +874/-116, plus migrasi baru `0099_order_phone_origin.sql`. Uji guard lulus, suite lengkap belum dijalankan |
| `claude/prd-phase-1-pun4sw-wip-609` | `claude/601-minors` (#609)                 | `02ee0d15` | 12 file, +94/-31. Suite belum dijalankan                                                                             |

Cara melanjutkan: checkout cabang WIP, selesaikan sisanya, jalankan suite lengkap, lalu merge cabang WIP ke cabang PR-nya dan push. Setelah itu balas setiap temuan Hermes, lalu kirim envelope minta review ulang (bagian 6). Hapus cabang WIP setelah isinya masuk ke PR.

### Merge terakhir (19 sampai 22 Okt)

#591, #592, #593, #594, #597, #600, #604, #607 (semua lulus uji QA di prod), lalu #615 dan #616 (alat dev ponytail).

## 5. Yang masih kurang

### Harus beres sebelum peluncuran

1. Selesaikan dan merge #610 (#608) dan #609 (#601).
2. QA putaran 3 untuk kasus yang tadinya terblokir (341 kasus di putaran 2), termasuk cek Counter untuk #533 yang dilewati.
3. Uji persona putaran 2 (#156) setelah Fase 1 dinyatakan selesai.
4. Bug order tamu yang berisiko salah cabang atau hilang item: #417 (checkout di tab lain pindah cabang), #409 (link bawa pulang lama membuka cabang lain), #390 (dua tab di meja yang sama saling menimpa), #376 (ketuk dua kali menambah item dua kali), #487 (ganti cara pesan di tab lain), #520 (harga keranjang lama setelah kembali dari checkout), #547 (keranjang Rp0 di bayar online).
5. Izin dan keamanan: #399 (manajer satu cabang mengubah peran semua cabang), #415 (aksi tanpa izin jadi jalan buntu).
6. Masukan harga: #418 ("25.000,5" tersimpan Rp250.005).
7. Uji akhir ringkasan harian WA (#563, #582, #596): owner menambahkan 087832132821 sebagai penerima ringkasan di satu merchant, lalu mengirim WA `AKTIFKAN RINGKASAN` ke +62 878-9774-7283. Setelah lulus, tutup #563.
8. Uji email di prod (#546, #555, #565, #594) setelah kuota Resend pulih. Penerima uji: email dan nomor uji milik owner (lihat thread INTEGRASI).
9. Uji sandbox refund/cancel otomatis Midtrans (#489 opsi B) sebelum dipakai di prod.
10. Rotasi kunci yang pernah tertempel di chat: kunci AI (Kenari), `SENTRY_AUTH_TOKEN`, kunci admin OpenWA dan password DB-nya. Dilakukan owner di Coolify atau lewat Hermes di server. Jangan menulis nilainya di mana pun.
11. Owner belum punya login Studio. Hermes di server menjalankan `npm run admin:create-user` (mencetak password sekali pakai) untuk akun platform admin owner.
12. ESB API asli (#62): butuh dokumen OMS dari ESB. Sampai ada, tetap memakai fake. Jangan menebak endpoint.
13. Reset data Nostro di prod sebelum peluncuran butuh persetujuan owner.
14. Gerbang G1 PRD: wawancara 20 sampai 40 owner restoran sungguhan. Semua angka riset saat ini simulasi.

### Lanjutan kecil yang sudah tercatat (bisa digabung per tujuan, maksimal 5 PR terbuka)

- **Counter:** #611 (panel Pelanggan saat bayar bill meja), #613 (lembar Bayar melebar di 390 px), #603 (tampilkan jawaban struk baru), #564, #362, #534, #556.
- **CRM:** #612 (kolom HP staf untuk anomali), #605 dan #540 (promo lewat email; tambahkan uji guard batas promo lintas kanal 7 hari dan batas holdout email 19 vs 20 penerima), #577, #578, #580 (promo WA terkirim setelah voucher kedaluwarsa), #558, #562, #504, #484, #394.
- **Struk:** #598 (halaman struk bill meja), #595.
- **Studio:** #567, #572, #526, #447, #421, #422, #416, #507, #410, #262, #522.
- **Order tamu:** #514, #488, #139.
- **Platform dan CI:** #541 (gerbang deploy dan merge tidak sepakat soal label basi; perlu keputusan), #532, #304, #258, #88, #89, #90.

### Keputusan yang masih menunggu

- #541: cara menyamakan gerbang deploy dan gerbang merge (label `needs-decision`).
- Saran PM CRM ke owner (tidak memblokir): dua nomor WA, satu untuk OTP dan struk, satu untuk promo.
- Batas anomali penukaran di kasir (3 kali per nomor per shift) masih asumsi; PM sudah ditanya.
- Kolom HP staf opsional (#612) belum diputuskan prioritasnya.

## 6. Cara agent melanjutkan

### Siapa mengerjakan apa

| Thread                                      | Peran                                                 | Session                                               |
| ------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| Implementasi PRD dan uji persona            | Engineering utama (PR #609, #610, Fase 1 dan 2)       | `cmsg_01NnghSHg4GZxktvpdYYD9SEB2iSiyeUAb6uqRAkhvehsb` |
| Riset persona owner restoran dan PRD        | PM ordering                                           | `session_019RNgm3p5tVErfeFV3UMEfx`                    |
| PM CRM Servana                              | PM CRM (semua permintaan CRM)                         | `session_016nz7fsV9mr89gE4zi5uN6Q`                    |
| Desain UI/UX Servana dari PRD               | Desainer                                              | `session_01JWj6FFiGua4oyjSj2iZfAW`                    |
| QA uji fitur Servana                        | QA (uji cepat sebelum merge, uji prod setelah deploy) | `session_01XKeBS8JgbyaeV4juJpaD6Y`                    |
| Daftar layanan pihak ketiga Servana         | INTEGRASI (vendor, kredensial, uji pihak ketiga)      | `session_01QFpd7nxUDBFwKCUCxxubkQ`                    |
| Percepat dan sederhanakan CI dan deployment | CI/deploy                                             | lihat `/mnt/project-files/servana-ci/rencana.md`      |

Alur: desainer, lalu PM, lalu engineering, lalu QA. Coordinator project mengarahkan permintaan baru.

### Aturan PR dan merge (dari owner)

- Semua PR ke `main` (tidak bertumpuk), siap (bukan draft), "Closes #N" ke sebuah **issue**, assign `jamalbaharun-umk`.
- Paling banyak 5 PR terbuka di seluruh repo. Gabungkan bagian dengan tujuan sama ke satu PR (maksimal 5 bagian, sekitar 2.500 baris).
- Tambahkan `do-not-merge` sampai QA uji cepat lulus. Jangan memasang label review sendiri.
- Merge hanya lewat auto-merge (ADR-060): `review:approved` dari Hermes pada head terbaru, CI hijau, tidak ada konflik, tidak ada `do-not-merge`. Jangan merge manual. Tidak ada agent yang menyetujui PR-nya sendiri.
- Saat ada temuan review: periksa seluruh jalur fitur dan perbaiki semua yang terkait dalam satu push ("Buat solusi yg komprehensif"). Setiap bug yang sampai ke review mendapat uji guard.
- Setelah perbaikan: balas setiap temuan, lalu kirim envelope ke Hermes:
  `scripts/channel/post.sh pr N --from claude --to hermes --kind ask --ref '#N' --turn hermes --need action --body-file F`
- Setelah setiap merge: sapu konflik semua PR terbuka (`git merge-tree --write-tree origin/main origin/<cabang>`), selesaikan dengan merge main (tanpa rebase).
- Jangan pernah menulis "@codex review". Perbaiki atau jawab temuan Codex.
- Tutup issue yang sudah beres dengan komentar cara perbaikannya.
- Deploy menolak berjalan bila ada PR yang sudah di-merge dengan `review:changes-requested` atau `do-not-merge`. Bila deploy berhenti, cek label itu dulu.

### Aturan produk yang sering terlupa

- Uang dalam rupiah bulat (integer), tidak pernah float.
- Status bayar hanya dari notifikasi Midtrans yang terautentikasi atau cek server. Server Key Midtrans tidak pernah sampai ke browser.
- Pesanan ke ESB hanya setelah lunas (termasuk pesanan tamu yang dibayar di kasir).
- Pembayaran gagal tidak pernah dihidupkan lagi; pembayaran telat pada pesanan yang sudah dibuat ulang direfund atau dibatalkan otomatis lewat API PG (#489 opsi B).
- WhatsApp hanya lewat OpenWA. Uji WA sungguhan hanya ke nomor uji owner.
- Perubahan nilai bawaan pengaturan hanya berlaku untuk merchant baru.
- Privasi: nama tamu tidak pernah tampil lengkap pada pencarian yang belum terbukti.
- Setiap query milik merchant dibatasi `merchant_id` (dan `store_id` bila relevan).

### Penomoran

- Main saat ini: migrasi sampai `0097`, ADR sampai `ADR-077`.
- #610 memakai `0098`; cabang WIP-nya menambah `0099`.
- Nomor bebas berikutnya: migrasi `0100`, `ADR-078`. Selalu cek main dan PR terbuka sebelum mengambil nomor. Jangan pernah mengubah migrasi yang sudah diterapkan; tambah migrasi baru lalu jalankan `npm run db:types`.

### Menyiapkan worker engineering

- Satu worktree per pekerjaan di `/home/user/wo-<slug>`, cabang `claude/prd-phase-1-pun4sw-<slug>` (atau cabang PR yang sudah ada).
- Setiap worker memakai database Postgres lokal sendiri. Setelah container restart: `service postgresql start`. Jalankan suite DB satu per satu (`--maxWorkers=1`) supaya Postgres tidak kehabisan shared memory. Jangan restart Postgres bersama.
- Worker tidak pernah menyentuh DB prod, Coolify, data Nostro, pembayaran, atau ESB. Akses server lewat Hermes atau owner.
- Rahasia baru ditulis di langkah manual PR (nama variabelnya saja, tanpa nilai).

### Urutan kerja yang disarankan setelah owner bilang lanjut

1. Selesaikan #610 dari cabang WIP-nya, minta review ulang Hermes, QA uji cepat, merge.
2. Selesaikan #609 dengan cara yang sama.
3. Beri tahu QA untuk uji prod, lalu nyatakan Fase 1 selesai ke QA (memicu QA putaran 3) dan jalankan uji persona putaran 2.
4. Kerjakan bug "harus beres sebelum peluncuran" di bagian 5, dikelompokkan per tujuan.
5. Tutup issue yang kodenya sudah di main (#158, #159, #402, #405, #442) setelah mencocokkan kriteria penerimaannya.
6. Mulai Fase 2 dengan `/team-plan` per issue, dimulai dari order WhatsApp dengan agen AI dan rekonsiliasi.
