# Studio untuk Servana Kasir: Station cetak dan tautan atur ulang kata sandi (KSR-02 UI, KSR-12 UI, #1144)

## Problem

Server KSR-02 (station cetak, penugasan, perangkat memegang station) dan KSR-12 (`createStaffPasswordResetLink`) sudah merge, tetapi manajer belum punya layar untuk keduanya. Tanpa layar, station hanya bisa diubah lewat API dan kasir yang lupa kata sandi masih menunggu admin platform.

Putaran ini dipercepat atas permintaan owner: satu PR besar menggantikan aturan «PR kecil» (`servana-kasir.md` bagian 7, butir 6 dan 9), karena server dan tes sudah ada dan hanya layar yang tersisa.

## Research

- Server yang dipakai: `src/server/stores/print-stations.ts` (`listPrintStations`, `savePrintStation`, `removePrintStation`, `setStationRoutes`, `previewRouting`, `dishesWithoutStation`), `src/server/counter/heartbeat.ts` (`listConnectedDevices`), `src/server/stores/devices.ts` (`listStoreDevices`, station tiap perangkat), `src/server/staff/staff.ts` (`createStaffPasswordResetLink`).
- Pola Studio yang diikuti: halaman cabang `stores/[storeId]/devices` (server component, `ActionForm`, `studio-section`), `run` dengan izin `device.manage` dan telemetri, `StoreTabs`; halaman staf (`staff/page.tsx`, `staff/actions.ts`), `CopyText` dan `InviteLinkForm` untuk tautan yang tampil sekali.
- Izin: melihat `store.read`; mengubah station `device.manage` (sama dengan halaman Perangkat). Tautan atur ulang `staff.manage`, dengan jangkauan peran dan cabang yang sudah dijaga server.
- Desain: lembar «Counter», file «Refactor UI Order» di Figcraft (frame «ROB STUDIO STATION» 1 sampai 8 dan «ROB STUDIO STAF (1)»; tautan ada di `servana-design/figcraft-tautan.md`, tidak disalin ke repo). Spesifikasi teksnya di `servana-design/fase-berikutnya/README.md` (bagian «Counter V2 dan Station cetak»). Frame tidak bisa dibuka dari sesi ini, jadi layar mengikuti spesifikasi teks dan pola Studio yang ada.

## Principles that apply

`docs/prd/README.md` (gerbang kesiapan UI), `AGENTS.md` (motion dan state: tanpa gerak baru; tiap kontrol punya keadaan default, fokus, ditekan, nonaktif, memuat, kosong, galat, sukses), `CLAUDE.md` (izin diperiksa di server, `merchant_id` dan `store_id` pada tiap kueri, sudah di lapisan layanan), `CONTENT_STANDARDS.md` dan `no-ai-slop` (teks jujur, tanpa klaim yang belum ada), `data-security.md` D6 (token tidak masuk log), `ponytail.md` (kode ramping: memakai lagi `ActionForm`, `CopyText`, `StoreTabs`).

## Asumsi (belum ada frame atau keputusan)

1. **A1.** Nama tab: «Station cetak» di samping «Kasir» pada tab cabang. Frame menyebut «Studio > Station cetak»; letak persisnya di navigasi belum digambar.
2. **A2.** Pratinjau routing memakai formulir GET (`?cek=<menu>`), bukan panel interaktif, supaya jalan tanpa JavaScript dan alamat hasilnya bisa dibagikan. Frame menggambar panel; perilakunya sama.
3. **A3.** «Cetak uji» tidak ada di layar ini: pencetakan terjadi di perangkat, tombolnya ikut layar pemasangan di aplikasi (KSR-03). Teks bantu menyebut «tekan Cetak uji di aplikasi» hanya di manual.
4. **A4.** Template awal per jenis usaha dan halaman «Panduan station printer» (tanda ?) belum dibuat. Pengganti: contoh nama di bawah kolom nama station dan halaman manual `docs/manual/station-cetak.md`.
5. **A5 (diperbarui setelah PNG desainer, `servana-design/counter-studio/`).** Frame staf terbaru: tombol «Atur ulang kata sandi», dialog «Kirim tautan» (sekali pakai, 2 jam, dikirim ke email, pelaku tercatat, tautan tidak di log). Selisih yang dipertahankan: tautan **tidak dikirim lewat email**, karena pengirim email yang ada (`sendInviteEmail`) terikat ke baris undangan dan hash tokennya, bukan ke reset; menembak alamat nyata tidak aman tanpa mekanisme itu. Layar memakai tombol dan dialog (langkah sebaris) bertombol «Buat tautan», lalu tampilkan-dan-salin. Frame lama: Frame «ROB STUDIO STAF (1)» menggambar kata sandi sementara. Keputusan owner kemudian (PRD keputusan 16 dan 18) dan server KSR-12 memakai tautan atur ulang, jadi layar memakai tautan. Tidak ada tombol WhatsApp: tautan disalin dan dikirim sendiri (instruksi putaran ini).
6. **A6.** Batas 10 tautan per jam ditulis di teks bantu sebagai angka tetap; bila `limits.ts` berubah, ubah `RESET_LINKS_PER_HOUR` bersamanya.
7. **A7.** Penyimpangan per item ditampilkan sebagai daftar centang per kategori di dalam `<details>` tertutup. Untuk menu ratusan item ini cukup; pencarian item belum ada (catatan di Risiko).
8. **A8.** Perangkat dianggap terhubung bila detak kurang dari 90 detik (nilai server, usulan KSR-04, belum diuji dengan layar mati).

## Alur per persona (simulasi, belum diuji dengan pengguna)

- **Manajer toko (cabang baru, belum ada penugasan).** Buka Cabang > pilih cabang > tab Station cetak. Melihat station Kasir dan teks «Selama belum ada penugasan, seluruh pesanan tercetak sebagai satu tiket biasa». Tambah «Dapur panas», centang kategori Makanan, Simpan penugasan. Buka Pratinjau routing, pilih «Nasi goreng», melihat «Dapur panas: belum ada perangkat» dengan peringatan. Pasang station ke perangkat di aplikasi (KSR-03), kembali, melihat perangkat dan station-nya di «Perangkat terhubung». Setelah penugasan pertama, item yang belum masuk station tampil di «Item tanpa station».
- **Owner.** Sama dengan manajer; juga membuat tautan atur ulang untuk kasir yang lupa kata sandi.
- **Manajer yang lupa-lupa (kasir tidak bisa masuk di jam sibuk).** Staf > buka kartu kasir > «Kirim tautan atur ulang kata sandi» > konfirmasi > salin tautan > kirim ke kasir lewat WhatsApp atau serahkan langsung. Kasir membuka tautan, membuat kata sandi baru, keluar dari semua perangkat dan masuk lagi.
- **Kasir.** Tidak punya izin `device.manage` atau `staff.manage`: tidak melihat tombol ubah; halaman Station cetak (bila punya `store.read`) hanya bisa dibaca.
- **Dapur dan tamu.** Tidak memakai layar ini. Dampak tidak langsung: tiket tercetak di station yang benar.

## Kasus tepi dan tampilannya

| Kasus                                                                                      | Tampilan                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cabang belum menugaskan apa pun                                                            | Tanpa tanda, tanpa daftar «Item tanpa station», tanpa tiket terpisah; pratinjau menjelaskan satu tiket biasa di station Kasir (aturan owner 8 Nov 2026).                            |
| Sudah ada penugasan, ada item tanpa station                                                | Bagian «Item tanpa station (n)» dengan teks bahwa item tetap tercetak di tiket «TANPA STATION» di station Kasir.                                                                    |
| Station tanpa perangkat                                                                    | Chip «Belum ada perangkat» (kata, bukan hanya warna), kalimat bahwa tiket menunggu, peringatan di pratinjau.                                                                        |
| Nama kembar atau kosong                                                                    | Galat dari server di bawah formulir (`role="status"`), mis. «Nama station ini sudah dipakai di toko ini. Pakai nama lain, misalnya "Dapur 2".»                                      |
| Nonaktifkan station                                                                        | Konfirmasi dulu (penugasan dan pemegangnya dilepas, item jatuh ke «TANPA STATION»); station Kasir tidak punya tombolnya. Station yang pernah mencetak dinonaktifkan, bukan dihapus. |
| Izin kurang                                                                                | Station tampil tanpa formulir, dengan satu kalimat alasannya. Aksi di server menolak lagi walau formulir dipalsukan (tes).                                                          |
| Cabang di luar jangkauan akun                                                              | Halaman tidak ditemukan (sama dengan halaman Perangkat).                                                                                                                            |
| Perangkat mati atau tidak melapor                                                          | Chip «Tidak terhubung», «aktif 3 jam lalu», laporan printer diberi tanda «(laporan terakhir)».                                                                                      |
| Belum ada perangkat                                                                        | Keadaan kosong yang menyebut aplikasi Servana Kasir.                                                                                                                                |
| Menu banyak                                                                                | Pengecualian per item di `<details>` tertutup; batas server 500 item per station dijawab dengan galat yang menjelaskan.                                                             |
| Offline (Studio)                                                                           | Halaman server-rendered; tanpa koneksi, browser menampilkan galat jaringan seperti halaman Studio lain.                                                                             |
| Tautan atur ulang: batas 10 per jam                                                        | Galat server «Terlalu banyak link ganti password dalam satu jam. Coba lagi nanti.» di samping tombol.                                                                               |
| Tautan atur ulang: akun juga di merchant lain, admin platform, diri sendiri, staf nonaktif | Galat server yang menyebut langkah berikutnya («Minta admin Servana»). Tombol hanya muncul untuk staf aktif yang dalam jangkauan.                                                   |
| Tautan lama                                                                                | Konfirmasi menyebut bahwa tautan sebelumnya langsung berhenti.                                                                                                                      |
| Salin gagal (tanpa izin clipboard)                                                         | Kolom tautan terpilih saat difokus, bisa disalin manual.                                                                                                                            |

## Keputusan

- Satu halaman `stores/[storeId]/station` dengan lima bagian: Station, Pratinjau routing, Item tanpa station, Perangkat terhubung; tambah station di bagian Station. Tidak ada migrasi dan tidak ada kode server baru selain tindakan formulir.
- Tindakan: `saveStationAction`, `removeStationAction`, `stationRoutesAction` (izin `device.manage`, telemetri `print_station_*`) dan `resetLinkAction` (izin `staff.manage`, telemetri `staff_reset_link_created`). Tautan atur ulang memakai `/admin/reset/<token>`; tidak ada email dan tidak ada pengiriman WhatsApp.
- Token hanya ada di respons ke browser pemanggil; tidak dicatat, tidak masuk telemetri.
- Tanpa gerak baru: tidak ada animasi yang ditambahkan, jadi tidak ada token motion baru. Kontrol baru memakai keadaan yang sudah ada (`ServingSpinner` pada tombol yang sedang memanggil server, fokus terlihat dari gaya Studio).
- Target sentuh 48 px untuk centang kategori, ringkasan «Pengecualian per item», dan kolom nama (acuan Studio dari lembar desain).

## Units

Satu PR besar (permintaan owner, 8 Nov 2026), dengan commit terpisah:

1. Tindakan server untuk station dan tautan atur ulang, telemetri.
2. Halaman Station cetak, tab cabang, komponen, gaya.
3. Tombol tautan atur ulang di daftar staf.
4. Tes: tindakan (izin, galat, hasil), DOM (nama aksesibel, aturan «tanpa penugasan», peringatan, hanya-baca, tautan sekali).
5. Panduan `docs/manual/station-cetak.md`, `docs/manual/reset-sandi-kasir.md`; PRD, ROADMAP, TELEMETRY.

## Definition of Done

- [x] Buat, ganti nama, nonaktifkan station; penugasan per kategori dan per item; pratinjau routing; daftar item tanpa station; perangkat terhubung dengan station yang dipegang.
- [x] Cabang tanpa penugasan tidak menampilkan «Tanpa station», daftar, atau tiket terpisah.
- [x] Teks «Perubahan berlaku untuk pesanan berikutnya…» ada di halaman.
- [x] Tombol «Kirim tautan atur ulang kata sandi» per staf aktif; tautan disalin, tidak dikirim; teks bantu tentang batas 10 per jam.
- [x] Nama aksesibel pada tiap kontrol, fokus terlihat, status tidak hanya warna, target sentuh 48 px.
- [x] Tes tindakan, izin, dan DOM; `telemetry.test.ts` hijau.
- [ ] Peninjauan owner atas tampilan nyata (tangkapan layar 390 px dan reduced motion di PR) dan pencocokan dengan frame Figcraft.

## Cara mengukur

- Station: berapa cabang punya sedikitnya satu penugasan (`print_station_routes_saved`), berapa kali pratinjau dibuka sebelum penugasan disimpan, berapa station tanpa perangkat setelah seminggu, dan jumlah «Item tanpa station» per cabang.
- Tautan atur ulang: `staff_reset_link_created` lalu pemakaian tautan dalam 2 jam (selisih dengan sesi kasir baru di akun yang sama); permintaan reset ke admin platform turun.
- Pertanyaan ke staf: berapa kali manajer bertanya «station ini mencetak ke mana».

## Risiko

- Layar belum dibandingkan dengan frame Figcraft yang sebenarnya (A1 sampai A5): owner atau desainer meninjau tangkapan layar di PR.
- Menu sangat besar membuat formulir penugasan berat (satu kotak centang per item per station). Bila terjadi, tambahkan pencarian item atau muat per kategori.
- Pembatasan 10 per jam dihitung setelah tautan dibuat (rencana KSR-12): dua permintaan serentak bisa lolos satu kali. Diterima.

## Verification

`npx tsc --noEmit`, `npx eslint` pada berkas yang berubah, `npx vitest run tests/station-actions.test.ts tests/staff-reset-link-action.test.ts tests/print-stations-dom.test.ts tests/telemetry.test.ts`, `npx prettier --check` pada dokumen. Layanan station dan tautan sudah diuji di PostgreSQL pada PR servernya.

## Rollout

Tanpa migrasi, env baru, atau langkah manual. Layar muncul setelah deploy; rollback: revert PR (data station tidak berubah).

## Plan review

Satu putaran: keputusan menaruh Perangkat terhubung di halaman Station (bukan di Perangkat) agar manajer melihat station, pemegangnya, dan status printer di satu tempat; halaman Perangkat tetap untuk menonaktifkan perangkat dan layar antrean.

## Selisih dengan PNG desainer (`servana-design/counter-studio/`, dicatat 8 Nov 2026)

Sudah disesuaikan: perangkat tampil dengan nama, kode (POS-01), dan ID lengkap; ringkasan memuat jumlah tiket terlambat; tombol staf «Atur ulang kata sandi» dengan langkah konfirmasi dan catatan «pelaku tercatat, tautan tidak di log»; «Tugaskan sekarang» pada item tanpa station di pratinjau; catatan «tidak mengubah apa pun» di pratinjau.

Belum, dicatat untuk PR lanjutan:

- Empat tab (Station, Penugasan, Pratinjau routing, Perangkat) dan kartu station dua kolom: halaman ini satu halaman dengan bagian berurutan. Penugasan ditampilkan sebagai centang kategori per station, bukan matriks kategori ke station.
- Pencarian item di pratinjau (frame 4): pratinjau memakai daftar pilihan.
- Frame 2 «Pakai template jenis usaha», tombol «Cetak uji» (frame 4, 5): Cetak uji terjadi di perangkat (KSR-03); template awal belum ada.
- Frame 5: pengaturan «Alarm tiket terlambat» dan «Batas terlambat (menit)» (alarm adalah bagian UI KSR-04; batasnya masih tetap 10 menit di server) dan status «Tidak aktif» bagi perangkat yang dicabut.
- Frame 6 (panduan di layar) dan 7 (format struk dan tiket), 8 (ubah nama dan kode perangkat): masuk KSR-09 dan KSR-03, bukan PR ini. Panduan sementara: teks bantu di halaman dan `docs/manual/station-cetak.md`.
- Kartu station memuat deskripsi fungsi («Struk pelanggan dan laci kas»): tidak ada kolomnya di data.
