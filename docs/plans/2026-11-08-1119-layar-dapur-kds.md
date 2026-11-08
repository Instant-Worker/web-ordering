# Layar dapur (KDS) dengan timer (#1119, FASE3-01)

## Problem

Dapur ramai butuh satu layar yang menunjukkan antrean pesanan, umur tiap pesanan sejak masuk dapur, dan pesanan yang terlambat. Kini dapur hanya menerima tiket cetak dan status per item dari Counter. Yang merasakan: staf dapur dan kasir kecil yang merangkap masak. Owner (8 Nov 2026) meminta jalan paralel; G2 tidak lagi menahan kode. Dan tidak ada ESB: pesanan yang dibayar tetap `placed` + `payment_status = paid`, dapur mengambil dari sana (ADR-102).

## Research

- Status dapur per item sudah ada: `order_items.kitchen_status` queued, preparing, ready, served, cancelled; trigger database menolak mundur (`db/migrations/0004_counter_offline_kitchen_daily_close.sql:89-110`).
- `src/server/counter/kitchen.ts`: `listKitchenItems` (antrean per cabang, sudah memakai `merchant_id`, `store_id`, dan menyembunyikan `pending_payment` dan `kitchen_awaits_payment`) dan `updateKitchenStatus` (urutan tidak mundur, ketukan ulang tidak mengubah apa pun, status pesanan mengikuti item lewat `syncOrderWithItems`). Izinnya `order.kitchen` atau `payment.take` (`kitchen.ts:20`). Keduanya hanya menerima konteks perangkat Counter; PR ini melebarkan tipenya ke `KitchenContext` (db, waktu, merchant+store, anggota+izin) agar Studio memakainya tanpa menyalin aturan.
- Studio punya izin `order.kitchen` pada peran Manajer dan Dapur (`src/server/staff/roles.ts`) dan jangkauan cabang per anggota (`storeReach`, `accessibleStoreIds`).
- Pesanan terjadwal punya `kitchen_release_at` dan `kitchen_released_at`; pesanan "bayar di kasir" baru masuk dapur setelah dibayar (`kitchen_awaits_payment`).
- Tes yang ada: `tests/counter-operations.test.ts` (status dapur di PostgreSQL), `tests/void-window.test.ts`, `tests/studio-nav.test.ts`.
- Pertanyaan perangkat Nostro belum dijawab: layar landscape 1280x800 adalah ASUMSI.

## Keputusan

- **Tempat:** halaman Studio per cabang `/admin/m/[merchant]/kds?store=...`, bukan aplikasi baru dan bukan perangkat terdaftar. Dapur membuka Studio di tablet dengan akun peran Dapur. Alasan: nol infrastruktur baru; perangkat dapur khusus (token perangkat seperti Counter) menunggu jawaban Nostro.
- **Otorisasi layar dapur:** `order.kitchen` atau `payment.take` (sama dengan Counter), hanya di cabang dalam jangkauan anggota (`canUseKds`). Mengubah batas menit butuh `store.write`. Platform admin lolos. Semua query memakai `merchant_id` dan `store_id`.
- **Stasiun (ASUMSI):** tidak ada di model data. PR pertama tidak membuatnya. Sampai Nostro menjawab apakah dapur dibagi stasiun, satu papan per cabang. Bila perlu, kolom `stations` pada kategori menu di migrasi terpisah, dengan persetujuan owner.
- **Batas menit (ASUMSI):** HAMPIR 8 dan TERLAMBAT 15 menit (angka contoh desain), disetel per cabang di `store_settings.kds_warn_min` dan `kds_late_min` (migrasi 0162, tambahan saja, NULL = bawaan). Diuji dengan dapur sungguhan sebelum dianggap benar.
- **Timer:** sejak pesanan masuk dapur, yaitu yang terbaru dari `placed_at`, `paid_at`, `kitchen_released_at`. Pesanan terjadwal yang belum dilepas tidak tampil.
- **Kolom:** Baru, Dimasak, Siap diantar, menurut item yang paling belakang. Satu ketukan besar memajukan seluruh tiket satu langkah; di UI butuh dua ketukan (ketuk, lalu konfirmasi) karena tidak bisa mundur.
- **Layar selalu menyala (owner, 8 Nov 2026):** KDS adalah tampilan yang menyala sepanjang jam buka, berhari-hari. Lihat bagian «Layar selalu menyala» di bawah.
- **Kabar ke Counter:** halaman memuat ulang tiap 10 detik. Siaran WebSocket Counter dari tindakan di Studio tidak termasuk PR ini; papan pesanan Counter mengikuti pada muat ulang berikutnya.

## Principles that apply

`CLAUDE.md`: semua query scoped `merchant_id` dan `store_id`; migrasi baru, tidak mengubah yang lama; pesanan lunas tetap `placed`; aksesibilitas. `docs/principles/data-security.md`, `testing.md` (tes untuk aturan bisnis), `process.md` (jalur berisiko: migrasi butuh persetujuan owner). ADR-014 (status dapur per item), ADR-102.

## Desain (Figcraft)

File «Refactor UI Order», empat frame «ROB KDS» (tablet landscape 1280x800). Tautan hanya-lihat ada di `/mnt/project-files/servana-design/figcraft-tautan.md` dan catatan di `/mnt/project-files/servana-design/fase-berikutnya/README.md`; tidak ditulis di repo.

## Gerbang kesiapan UI (docs/prd/README.md)

Semua persona di bawah adalah simulasi sampai diuji dengan staf dapur sungguhan.

**1. Alur per persona**

| Persona (simulasi) | Alur |
| --- | --- |
| Juru masak, tangan basah, menatap dari 1 m | Buka layar, lihat kolom Baru, ketuk «Mulai masak» pada tiket tertua, ketuk «Ya, mulai» (dua ketukan, tombol 56 px). Kemudian «Siap», lalu «Sudah diantar». |
| Kasir kecil yang merangkap masak | Pakai layar yang sama dengan akun Kasir; melihat tiket dan memajukannya antara melayani tamu. |
| Manajer cabang | Memantau jumlah tiket HAMPIR dan TERLAMBAT; menyetel batas menit di «Atur batas waktu» (butuh `store.write`). |
| Pemilik multi-cabang | Memilih cabang dari daftar cabang yang dijangkau; tidak melihat cabang lain. |

**2. Kasus tepi** (tampilan masing-masing diminta ke desain bila frame belum memuatnya):

- Kosong: «Belum ada pesanan di dapur. Pesanan baru muncul di sini sendiri.»
- Koneksi putus: banner «Koneksi putus. Tombol dikunci sampai tersambung lagi.»; tombol aksi nonaktif; timer tetap berjalan dari jam perangkat.
- Izin kurang: «Akun ini tidak punya izin membuka layar dapur. Minta pemilik menambahkan izin Dapur.»
- Konflik: dua perangkat mengetuk tiket yang sama; langkah kedua tidak mengubah apa pun (`updateKitchenStatus` idempoten), tiket muncul di kolom barunya pada muat ulang.
- Dibatalkan atau di-void saat tampil: hilang pada muat ulang; ketukan pada tiket itu dijawab «Pesanan ini sudah tidak ada di dapur».
- Banyak pesanan: daftar dibatasi 500 item (batas `listKitchenItems`); kolom bisa digulir; tiket TERLAMBAT tampil dulu bila lebih dari layar.
- Pesanan belum lunas (bayar dulu): tidak tampil; bayar di kasir tampil setelah dibayar.

**3. Kriteria selesai** (dapat diuji)

- [ ] Tiket muncul di kolom benar menurut status item; urut tertua dulu (tes `tests/kds-board.test.ts`).
- [ ] HAMPIR dan TERLAMBAT tampil sebagai teks, bukan hanya warna; batas mengikuti cabang (tes).
- [ ] Aksi memajukan satu langkah dan idempoten; tidak menyentuh cabang atau merchant lain (tes DB `tests/kds-board-db.test.ts`).
- [ ] Setiap tombol punya nama aksesibel yang memuat nomor pesanan; fokus terlihat; kontras teks sedikitnya 4.5:1 (tes kontras seperti `studio-button-contrast.test.ts`); target sentuh sedikitnya 44 px; waktu yang berganti tidak diumumkan tiap detik (live region sopan hanya untuk tiket baru dan perubahan tingkat); reduced motion: tanpa animasi selain pergantian warna.
- [ ] Tidak ada tombol mundur; aksi besar butuh dua ketukan.
- [ ] Kriteria layar selalu menyala (bagian di bawah) terpenuhi, termasuk tes pembersihan timer.

**4. Panduan pengguna:** teks di layar (keadaan kosong, petunjuk di dekat tombol «Mulai masak» bahwa langkah tidak bisa mundur, galat yang menyebut langkah berikutnya) dan satu halaman `docs/manual/kds-layar-dapur.md` ditulis di PR UI dengan `no-ai-slop` dan `docs/CONTENT_STANDARDS.md`.

**5. Pecahan PR**

1. PR ini: rencana, migrasi 0162, `src/server/kds/board.ts`, pelebaran tipe konteks dapur, tes. Tanpa UI.
2. PR UI (#1119, dikerjakan): halaman Studio «Dapur» dan halaman `/kds` untuk tablet, kode layar lewat `ordering_devices` (tanpa migrasi baru), wake lock, layar penuh, suara, manual, tes DOM, kontras, dan pembersihan pewaktu.
3. Bila Nostro menjawab: stasiun, atau perangkat dapur khusus.

Jalur berisiko: `db/migrations` (persetujuan owner di badan PR), `src/server/counter` (hanya tipe).

**6. Cara mengukur** (setelah rilis, di Nostro): waktu dari pesanan masuk sampai «Siap» (median dan persentil 90) per cabang; jumlah tiket TERLAMBAT per hari; ketukan per tiket (target 3); berapa kali staf menanyakan cara memakai dalam dua minggu pertama; pemakaian tombol «Sudah diantar» dibanding Counter.

## Layar selalu menyala (owner, 8 Nov 2026)

Tablet dapur dibiarkan menyala berhari-hari. Semua poin ini masuk PR UI kecuali yang bertanda server. Persona tetap simulasi.

1. **Layar tidak tidur:** Screen Wake Lock API (`navigator.wakeLock.request("screen")`); kunci diminta lagi saat `visibilitychange` menjadi `visible` (peramban melepasnya saat tab tersembunyi). Bila tidak didukung atau ditolak: petunjuk di layar untuk menyetel tablet agar tidak tidur (tampilan: «menunggu desain»).
2. **Layar penuh:** tombol masuk dan keluar layar penuh (Fullscreen API); bila tidak didukung, tombol tidak tampil.
3. **Sambung ulang dan umur data:** polling dengan backoff, penunjuk koneksi (tersambung, mencoba lagi, putus) dan teks «Data terakhir: N detik lalu» yang selalu terlihat; saat putus, tombol aksi terkunci (kasus tepi di atas). Indikator: «menunggu desain».
4. **Pulih setelah muat ulang atau restart tablet tanpa login ulang manual (dibangun tanpa migrasi).** Layar adalah baris `ordering_devices` bertipe `kitchen_display` (tipe itu sudah ada di CHECK sejak 0001), memakai kolom pairing, hash token, status, dan `last_seen_at` yang sama dengan perangkat Counter. Keputusan ini menggantikan usulan tabel `kds_screens` (0163):
   - Staf dengan `device.manage` membuat layar di Studio untuk satu cabang (kode `DAPUR-n`). Kode pasang 8 karakter, sekali pakai, berlaku 24 jam (`PAIRING_TTL_MS` Counter).
   - Tablet membuka `/kds`, memasukkan kode sekali lewat `POST /api/kds/pair` (rute biasa, karena aksi server tak boleh di luar admin; dibatasi `pairing_ip`, 15 menit seperti Counter), dan server memberi cookie `kds_screen` (`httpOnly`, `Secure`, `SameSite=Lax`, path `/`, 90 hari (dibaca `/kds` dan `/api/kds`)) berisi token acak yang hanya disimpan sebagai hash. Token tidak kedaluwarsa di server; masa hidupnya ditentukan pencabutan.
   - Otorisasi per cabang: token hanya membuka papan satu cabang itu dan hanya dua hal, membaca antrean dapur dan memajukan tiket; tidak membuka Studio, laporan, atau cabang lain. Pelaku di catatan audit: nama layar, bukan anggota.
   - Pencabutan: staf mencabut layar dari daftar «Layar dapur» (status Nonaktif, atau Pasang ulang yang menghapus hash token); setiap permintaan memeriksa token, jadi pencabutan berlaku saat itu juga. Mencabut atau menonaktifkan akun tidak memengaruhi layar, karena layar bukan akun.
   - Alternatif yang ditolak: masuk dengan akun Dapur biasa dan sesi panjang. Lebih sederhana, tetapi sesi bocor ke seluruh Studio dan berhenti pada kedaluwarsa sesi. ASUMSI: tampilan «menunggu desain» (halaman kode layar, daftar layar).
   - Akibat pada bagian Keputusan di atas: jalur layar-dengan-kode ini menggantikan «dapur memakai akun peran Dapur» untuk tablet; akun Dapur tetap bisa membuka halaman yang sama dari peramban. `advanceTicket` perlu pelaku non-anggota (catatan audit memakai nama layar); ditangani di PR UI.
5. **Tahan berhari-hari:** satu pewaktu pembaruan dan satu pewaktu jam untuk seluruh papan (bukan per tiket), keduanya dibersihkan saat komponen dilepas; tidak ada daftar yang tumbuh tanpa batas (tiket yang hilang dari respons dibuang); respons dibatasi 500 item. Tes unit: pewaktu dibersihkan saat dilepas, tidak ada pewaktu ganda setelah banyak sambung ulang, kunci layar dilepas saat dilepas (fake timers).
6. **Suara dan penanda pesanan baru:** bunyi pendek dan penanda tiket baru (tepi berwarna dan teks «Baru»), tombol bisukan yang diingat per perangkat. Peramban menolak suara otomatis sebelum ada ketukan di halaman, jadi layar meminta satu ketukan awal («Ketuk untuk menyalakan suara»); ajakan itu «menunggu desain». Tanpa ketukan, penanda visual tetap jalan.

Kriteria selesai tambahan: wake lock diminta lagi setelah tab kembali terlihat (tes dengan `wakeLock` palsu); tanpa dukungan, petunjuk tampil dan tidak ada galat; indikator koneksi dan umur data terbaca pembaca layar tanpa diumumkan tiap detik; token yang dicabut ditolak pada permintaan berikutnya (tes DB); token cabang A ditolak untuk cabang B (tes DB); tidak ada pewaktu tersisa setelah komponen dilepas.

Cara mengukur tambahan: berapa kali layar harus dipasangkan ulang per minggu; lama papan tanpa data segar (umur data di atas 60 detik); keluhan layar mati.

Perlu frame desain tambahan («menunggu desain»): indikator koneksi dan umur data, ajakan ketuk awal untuk suara, petunjuk layar tidak tidur, halaman kode layar dan daftar layar.

## Catatan review untuk PR UI (Hermes, 8 Nov 2026)

- `saveThresholds` (`src/server/kds/board.ts`) memakai `bumpStoreVersion` bila kolom batas menit ikut disinkronkan ke Counter; periksa di PR UI.
- `advanceTicket` menolak tiket yang `kitchen_release_at`-nya di masa depan (jaga di sisi aksi, bukan hanya di daftar).
- `saveThresholds`: kolom `kds_warn_min` dan `kds_late_min` tidak disinkronkan ke Counter (Counter tidak membacanya), jadi `bumpStoreVersion` tidak dipanggil. Bila Counter kelak membacanya, panggil di transaksi yang sama.
- `advanceTicket` menolak tiket yang `kitchen_release_at`-nya di masa depan (dikerjakan, dengan tes DB).
- Tidak ada migrasi baru di PR UI, jadi tidak ada kartu persetujuan owner tambahan; 0162 sudah di main.

## Warna brand di KDS (permintaan owner, 8 Nov 2026)

KDS mengikuti warna brand cabang, bukan hijau tetap. Desain: bagian «Warna brand di semua sistem» dan frame «ROB WARNA BRAND» (`servana-design/fase-berikutnya/README.md`).

- `src/lib/brand/palette.ts` mendapat turunan gelap: `darkBg` (warna kedua bila luminansinya di bawah 0,06, selain itu utama dicampur 82% hitam), `darkCard` (darkBg + 22% utama, 14% bila utama terang), `darkLine` (darkBg + 18% putih), `onDark` #f6f3ec, `primaryOnDark` (utama dicerahkan sampai 7:1 di darkBg dan darkCard), `mutedOnDark` (7:1 di keduanya). Diekspor sebagai `--brand-dark-*`, `--brand-on-dark`, `--brand-primary-on-dark`, `--brand-muted-on-dark`. Warna tersimpan tidak pernah diubah atau ditolak; hanya turunan yang disesuaikan.
- Papan memakai merek cabang (`getStoreBrand`). Permukaan, garis, teks, judul kolom, tanda «Baru», dan tombol aksi (utama yang dicerahkan, teks gelap) mengikuti brand. Warna status (HAMPIR, TERLAMBAT, tiket terlambat, tombol konfirmasi jingga) tetap dan selalu disertai teks; pada tiket terlambat teks sekunder memakai teks penuh karena permukaannya warna status.
- Struk printer dikecualikan (hitam putih).
- Tes: `tests/brand-dark.test.ts` (rumus) dan `tests/kds-contrast.test.ts` (sepuluh brand sulit: putih, hitam, kuning, merah mirip status, hijau mirip status, biru tua, abu, dua warna hampir sama, kedua terang): teks 7:1 di permukaan turunan, warna status 4.5:1, warna tersimpan tidak berubah.
- Di luar PR ini: Studio mengikuti brand, Counter Android, pratinjau multi-permukaan di halaman Brand (temuan desain, PR terpisah).
- Catatan: warna status HAMPIR dan TERLAMBAT dicerahkan sedikit (#ffd37a, #ffb3a8) agar tetap 4.5:1 di kartu yang terang pada brand putih.

## Units

1. **Migrasi 0162 dan tipe**: `store_settings.kds_warn_min`, `kds_late_min` (rentang 1 sampai 240, berpasangan, warn < late); `src/server/db/types.ts` diperbarui sama dengan keluaran `npm run db:types`. Tes: `tests/kds-board-db.test.ts`.
2. **Server KDS**: `src/server/kds/board.ts` (tiket, timer, otorisasi, batas, `advanceTicket`) dan `KitchenContext`. Tes: `tests/kds-board.test.ts`, `tests/kds-board-db.test.ts`.
3. **UI** (PR berikutnya, sesudah gerbang).

## Definition of Done (PR ini)

- [ ] Migrasi hanya menambah kolom; versi aplikasi lama tetap jalan.
- [ ] Counter tidak berubah perilaku (hanya tipe dilebarkan, `listKitchenItems` menambah tiga kolom keluaran).
- [ ] Tes unit hijau; tes DB hijau di CI dengan PostgreSQL.

## Verification

`npx tsc --noEmit`, `npx eslint`, `npx vitest run tests/kds-board.test.ts tests/void-window.test.ts tests/studio-nav.test.ts`. Tes DB (`TEST_DATABASE_URL`) tidak dapat dijalankan di sandbox penulis (tanpa PostgreSQL); dijalankan CI.

## Rollout

Migrasi 0162 berjalan saat start (ADR-031), tambahan saja. DB produksi tidak disentuh sebelum persetujuan owner. Rollback: revert PR; kolom tetap, tidak dibaca.

## Plan review

Satu lintasan sendiri. Temuan: (a) timer dari `placed_at` salah untuk pesanan bayar-di-kasir dan terjadwal, jadi dipakai yang terbaru dari tiga waktu; (b) menyalin aturan urutan status ke Studio berisiko menyimpang, jadi `updateKitchenStatus` dipakai ulang lewat tipe konteks yang lebih sempit; (c) siaran WebSocket dari Studio ditunda dan dicatat.
