# PRD: Servana Agentic, persona keahlian dengan laporan, tabel, dan diagram

Status: **rencana disetujui owner, Fase 0 dimulai** (13 November 2026, ID AGT-00, #1380; PR dokumen #1381). Peminta: owner. Menggantikan rencana di #1194 (Hermes, 10 November); isu itu tetap terbuka sebagai topik. Rencana kerja: `docs/plans/2026-11-13-1380-servana-agentic.md`. Keputusan arsitektur: ADR-120.

Desain UI: papan **AGT** di Figcraft https://figcraft.instantserver.dev/ (belum digambar; gerbang kesiapan di `docs/prd/README.md` berlaku, jadi tidak ada UI yang ditulis sebelum papannya ada). {{FIG:AGT}}

## 1. Ringkasan

Servana sudah punya bahannya: menu, order, dapur, CRM, laporan, HPP, laba rugi, PB1, approval. Yang belum ada adalah cara memakainya lewat percakapan. Servana Agentic membungkus fungsi Server yang sudah ada sebagai **tool bertipe** dan menyusunnya menjadi **persona**: tiap persona punya satu keahlian, tool sendiri, cara bicara sendiri, dan bisa menghasilkan **laporan, tabel, dan diagram** dari data merchant yang sedang login.

Kerangka: **Mastra** untuk agent, tool, workflow, memori, evaluasi, dan observabilitas. **A2UI** (v1.0) untuk tampilan: agent mengirim JSON deklaratif, bukan kode, dan hanya boleh memakai komponen dari katalog Servana. Agent ini untuk staf dan pemilik di Studio. Kak Servi (tamu) tidak berubah.

## 2. Keputusan owner (13 November 2026)

1. Mastra dan A2UI dipakai. "Bebas membuat komponen" berarti **katalog terkunci yang kaya**: agent bebas memilih, menyusun, dan mengisi komponen, tidak bisa membuat komponen di luar katalog. Kanvas bebas (HTML dari model di sandbox) tidak dikerjakan.
2. Urutan: **Keuangan dulu**, lalu Pajak.
3. Pajak mencakup rekap, laporan, dan **proyeksi pajak**. Proyeksi selalu ditandai estimasi dan memuat rumus serta asumsinya.
4. Agent masuk **paket Emas**.
5. Mulai sekarang (Fase 0).
6. Persona harus terasa alami: punya cara tutur sendiri, memakai fitur Mastra secara penuh, dan menampilkan laporan, tabel, dan diagram secara menyeluruh.

## 3. Tujuan dan metrik

- **Keuangan:** persentase tabel yang cocok dengan halaman laporan asli (target 100%); pertanyaan lanjutan per sesi; waktu dari pertanyaan ke tabel yang bisa diunduh.
- **Pajak:** persentase rekap PB1 yang cocok dengan laporan PB1 (target 100%); selisih proyeksi dengan angka akhir bulan (diukur setiap bulan, ditampilkan ke owner).
- **Umum:** token dan biaya per run, run gagal, run berakhir di persetujuan vs ditolak, persona yang salah dipilih pengarah, owner yang kembali memakai dalam 7 hari.
- Tidak dipakai: "pesan per hari" dan "pengguna aktif agent".

## 4. Persona pengguna

Persona pengguna adalah simulasi sampai diuji pengguna nyata (aturan di `docs/prd/README.md`).

- **Owner:** tidak mau membuka sembilan halaman; ingin satu jawaban dan satu tabel.
- **Staf keuangan merchant (Akuntan):** perlu angka yang bisa diunduh dan diperiksa silang. Izin `finance.*` (ADR-113).
- **Manajer toko:** perlu tahu apa yang bocor hari ini.
- **Kasir:** tidak memakai agent di Fase 0 sampai 6.

## 5. Persona agent dan cara tuturnya

Nama persona dan avatar adalah keputusan desain (Figcraft); di sini hanya pekerjaan dan nada. Semua persona: Bahasa Indonesia, kalimat pendek, menyebut sumber angka, mengaku bila tidak tahu atau datanya kosong, tidak membujuk, tidak berlagak ahli di luar tool-nya. Sapaan ke pengguna mengikuti `docs/CONTENT_STANDARDS.md`.

| Persona | Pekerjaan | Cara tutur | Tool (read-only kecuali disebut) |
| --- | --- | --- | --- |
| **Keuangan** | Laba rugi, food cost, margin per menu, biaya, biaya transaksi, selisih rekonsiliasi | Tenang dan teliti. Membuka dengan angka paling penting, lalu penyebab, lalu satu langkah. Selalu menyebut periode dan toko. | `costing.*`, `pnl.report`, `reports.sales`, `fees.summary`; rekonsiliasi setelah Servana Pay stabil |
| **Pajak** | Rekap PB1, laporan pajak, proyeksi pajak | Hati-hati dan jelas bedanya fakta dan perkiraan. Kata "estimasi" dan rumusnya selalu tampil. Menyarankan akuntan untuk keputusan, tidak memutuskan. | `reports.pb1`, `tax.projection` (hitung dari data, bukan dari model) |
| **Operasional** | Pesanan, campuran menu terjual, menu sering habis, waktu tiket dapur, stok kritis | Lugas dan cepat, seperti kepala dapur yang melapor. | `orders.list`, `orders.item_mix`, `kds.tickets_stats`, `costing.ingredients`, `menu.unavailable` |
| **Kasir/POS (laporan)** | Menjelaskan shift, tutup hari, selisih kas, log approval | Singkat, urutan kejadian, tanpa menyalahkan orang. | `anomaly.shifts`, `approvals.list`, `reports.performance` |
| **Owner** | Ringkasan pagi dan tanya jawab lanjutan | Hangat seperti rekan pagi hari; tiga hal terpenting, bukan semua hal. | `facts.daily`, memanggil tabel persona lain |
| **CRM** | Segmen dan draf pesan | Ramah dan kreatif, tetapi tidak mengarang diskon atau klaim. | `crm.segment_preview`, `crm.consent_check`, `crm.draft_message`; `crm.create_campaign_draft` (tulis, persetujuan) |
| **Onboarding** | Dokumen menu menjadi draf menu | Sabar dan banyak bertanya balik; tidak menebak harga. | `menu.read_document`, `menu.draft_preview`; `menu.commit_draft` (tulis, persetujuan) |

Nama fungsi Server mengikuti rujukan di #1194; setiap nama diperiksa terhadap kode saat unit-nya dikerjakan, dan yang tidak ada dicatat di kartunya.

**Satu pintu.** Pengguna melihat satu kotak tanya. Pengarah memilih persona dari daftar yang boleh dipakai peran itu; bila ragu, agent bertanya balik. Pemilihan persona manual tersedia. Persona terpisah di belakang layar: instruksi, daftar tool, memori, dan kuota sendiri.

## 6. Fitur Mastra yang dipakai

| Fitur | Pemakaian | Status verifikasi |
| --- | --- | --- |
| Agent dan model | Satu `Agent` per persona, instruksi dari berkas persona; model dari penyedia sendiri (bukan gateway Mastra) | Dokumentasi dibaca |
| Tool (`createTool`) | `inputSchema` dan `outputSchema` zod di setiap tool; tanpa `merchantId` | Dokumentasi dibaca |
| `requestContext` | Tenant, toko, dan izin diisi middleware dari sesi login; `requestContextSchema` membuat tool gagal tertutup | Dokumentasi dibaca |
| Workflow | Laporan bulanan berlangkah (ambil data, hitung, susun, simpan); persetujuan dengan `suspend` dan `resume` | `suspend`/`resume` dibaca; persetujuan tool belum |
| Memori | Riwayat percakapan per merchant dan per pengguna, di database kita, tidak lintas merchant, dihapus otomatis setelah 90 hari, bisa dilihat dan dihapus pengguna ("Lupakan percakapan"); angka usaha tidak disimpan sebagai fakta tetap (selalu diambil ulang dari tool); ikut kuota (ADR-116, keputusan 13 November 2026) | Dibangun 14 November 2026 (migrasi 0181; panel punya "Yang diingat asisten" dan "Lupakan percakapan") |
| Evaluasi | Uji otomatis: kepatuhan slot angka, tool yang tidak boleh dipakai, tutur persona; dijalankan di CI dan sebelum mengganti model | Dibuktikan di Fase 0 |
| Observabilitas | Jejak berisi metadata saja (persona, tool, token, biaya, status) | Dibuktikan di Fase 0 |
| Pengarah (supervisor/jaringan agent) | Memilih persona | Dibuktikan di Fase 0; cadangan: pengarah sederhana buatan sendiri |

Tidak dipakai: vector DB, suara, pasar agent, server MCP publik.

## 7. Mesin laporan dan diagram

Satu bentuk data untuk semua laporan. Persona baru tidak menulis tampilan lagi.

```
ReportTable {
  id, title, generatedAt, range, filters,
  columns: [{ key, label, type: rupiah | integer | percent | date | text }],
  rows, totals?, sourceHref   // rupiah = integer; sourceHref = halaman asli di Studio
}
```

- Tool laporan mengembalikan `ReportTable` (`outputSchema`). Model memilih tool, rentang, dan filter, lalu menulis narasi pendek dengan slot `{{fact:id}}`. **Model tidak pernah mengetik angka uang.** Server menampilkan angka lewat `formatRupiah`.
- **Diagram** dibuat dari `ReportTable` yang sama oleh komponen katalog: batang, batang bertumpuk, garis, komposisi (donat tipis), dan air terjun (waterfall) untuk laba rugi. Digambar sebagai SVG di komponen kita sendiri (tanpa pustaka grafik baru). Setiap diagram punya tabel data yang bisa dibuka, label teks, dan kontras yang lolos, jadi bisa dipakai pembaca layar.
- **Unduh:** CSV lewat route server yang memeriksa sesi, merchant, dan toko, serta mencatat audit. Excel dan PDF menyusul bila diminta.
- Setiap tabel dan diagram punya tautan `sourceHref` ke halaman Studio yang sama, supaya owner bisa memeriksa silang.
- Hasil run (tabel, bukan hanya teks) disimpan di payload run, tidak ada tabel per laporan.

### Proyeksi pajak

- Dihitung oleh fungsi Server dari data order yang sudah ada, bukan oleh model. Metode awal: pajak berjalan bulan ini dan laju harian, diproyeksikan ke akhir bulan, dengan rentang (bawah dan atas dari variasi hari-hari sebelumnya) dan rumus yang ditampilkan.
- Tarif dan dasar pajak datang dari **konfigurasi merchant**: PB1 dari aturan biaya yang sudah ada (ORD2-11b). Jenis pajak lain (misalnya PPh final atau PPN) hanya diproyeksikan setelah akuntan merchant memberi aturannya; tanpa itu, persona menjelaskan apa yang dibutuhkan dan tidak menebak.
- Setiap keluaran pajak memuat: "estimasi untuk perencanaan, bukan nasihat pajak, bukan pelaporan". Persona tidak melapor ke instansi mana pun.
- Faktur dan pajak tagihan Servana tetap ditunda sampai akuntan (ADR-114); itu bukan pajak merchant dan tidak dibahas di sini.

## 8. Katalog A2UI v1

Dibuat dari sistem desain Studio, brand merchant berlaku (keputusan 8 November). Desain di Figcraft lebih dulu.

`Teks`, `KartuAngka`, `Tabel`, `Grafik` (lima jenis di bagian 7), `Daftar`, `Peringatan`, `Sumber`, `TombolAksi`, `KartuPersetujuan`.

- Setiap aksi dari UI kembali ke server sebagai peristiwa bertipe yang divalidasi, bukan sebagai kalimat untuk model.
- `KartuPersetujuan` memanggil endpoint persetujuan manusia; model tidak bisa menyetujui dirinya sendiri.
- Komponen baru masuk lewat PR dengan desain dan uji.
- Semua teks dari data (nama menu, catatan tamu) di-escape saat ditampilkan.

## 9. Aturan yang berlaku untuk semua persona

1. Setiap tool memanggil fungsi Server yang sudah ada, dalam proses yang sama. Butuh logika baru berarti Server yang diperbaiki.
2. Tool read-only kecuali `write: true`; setiap tool tulis punya persetujuan manusia.
3. Tidak ada `merchantId`, `storeId`, atau `actorId` di `inputSchema`. Semua dari `requestContext`.
4. Model tidak mengetik angka uang (bagian 7).
5. Uang tidak bergerak karena agent: tidak ada tool yang memanggil gateway, menandai refund selesai, atau mengubah status pembayaran.
6. Data dari tamu dan menu tidak tepercaya (bisa memuat perintah tersembunyi): tidak ada jalan tulis tanpa persetujuan manusia.
7. Penjaga deterministik sebelum model, memakai pola `src/server/robot/guard-words.ts` (ADR-108).
8. Kuota per merchant per persona per bulan; kuota habis berarti agent diam dan fitur biasa tetap jalan. Setiap aksi agent punya jalan manual di Studio.
9. Audit untuk setiap run yang menyentuh data pelanggan. Jejak ke PostHog hanya metadata sampai region PostHog diputuskan dan ditinjau hukum.
10. Tampilan baru mengikuti desain di Figcraft; semua teks yang tampil ke pengguna diaudit dengan `no-ai-slop` (aturan owner, 13 November).
11. **Paket Emas.** Agent hanya tampil untuk merchant yang memilikinya. Sampai ada model paket di kode (hari ini "Emas" hanya ada di situs publik), saklarnya per merchant dan hanya platform admin yang mengubahnya.

## 10. Matriks progres per fitur

| ID | Fitur | Status | Progres kode | Unit test | E2E | QA | Desain | Deploy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| AGT-00 | Fondasi: Mastra di Next 16, `requestContext`, dua tool (`facts.daily`, `reports.sales`) menjadi `ReportTable`, unduh CSV, kuota, jejak metadata, uji dua merchant | Sebagian (dimulai 13 Nov 2026) | Isu #1380; PR #1381 (dokumen, terbuka); ADR-120 ada di PR #1381 (belum merge); PR #1384 (kode: modul agent, `reports_sales`, `facts_daily`, slot angka, unduh CSV, persona Keuangan dan route `POST /admin/m/[merchant]/agent/run` lewat Mastra dan Anthropic, batas harian; terbuka); Mastra di Next 16.3.5 terbukti (build dan jalan) | Belum | Belum | Belum | Papan AGT belum ada | Belum; paket Emas (14 Nov 2026): `stores.plan` (migrasi 0182) diatur admin platform, agent aktif bila ada toko Emas yang aktif (daftar `AGENT_MERCHANT_SLUGS` dihapus 15 Nov 2026); `tests/agent-plan.test.ts` |
| AGT-01 | Katalog A2UI v1 dan panel agent di Studio | Sebagian (14 Nov 2026): panel Keuangan (tombol Tanya, panel kanan 560 px dan layar penuh di HP, tabel dengan Unduh CSV, kalimat mengalir, indikator berpikir, kuota habis dan galat); katalog penuh (grafik, kartu estimasi, persetujuan) belum | Panel di PR ini; aliran di #1398 | `tests/agent-panel-dom.test.ts`, `tests/agent-stream.test.ts` | Belum | Belum | Papan AGT (`board-agt.html`); impor Figcraft menunggu Hermes | Belum |
| AGT-02 | Persona Keuangan: laba rugi, food cost, margin, biaya, diagram | Sebagian (15 Nov 2026): rincian penjualan (`reports_finance_summary`: nilai menu, diskon, biaya dan pajak di struk, pembulatan, penjualan bersih, dikembalikan, dibayar) dari laporan penjualan Studio; judul tabel menyebut belum termasuk biaya bahan (HPP) dan persona tidak menyebut laba, food cost, atau margin. Laba rugi, food cost, margin, dan diagram menunggu input HPP per item (backlog, keputusan koordinator 15 Nov) | Belum | Belum | Belum | Belum | Belum | Belum |
| AGT-03 | Persona Pajak: rekap PB1, laporan, proyeksi | Sebagian (14 Nov 2026): rekap PB1 (`tax_pb1_recap`), unduh CSV, pemilih asisten, dan proyeksi PB1 bulan ini sebagai kartu ESTIMASI (`tax_pb1_projection`: rata-rata hari selesai dikalikan jumlah hari, bilangan bulat, dengan caranya tertulis); pajak selain PB1 menunggu aturan dari akuntan merchant | #1403, PR ini | `tests/agent-pb1.test.ts`, `tests/agent-pb1-projection.test.ts`, `tests/agent-persona-evals.test.ts` | Belum | Belum | Papan AGT (kartu estimasi) | Belum |
| AGT-04 | Persona Onboarding: dokumen menu menjadi draf | Sebagian (14 Nov 2026): persona Onboarding memeriksa kesiapan menu (`reports_menu_status`: kategori, hidangan dijual, dimatikan, tanpa foto, tanpa harga, tanpa kategori; hanya hidangan, bukan pilihan kustomisasi; butuh `menu.read`, hanya membaca) dan mengarahkan dokumen ke Impor menu di Studio, yang sudah membaca foto atau PDF menjadi draf yang bisa diubah dan tidak menyimpan apa pun sebelum pemilik menyimpan (hidangan tanpa harga tersimpan nonaktif). Panel percakapan tidak menerima unggahan dokumen dan tidak menulis menu: jalur kedua akan menggandakan aturan harga Impor menu | PR ini | `tests/agent-menu-status.test.ts`, `tests/agent-persona-evals.test.ts` | Belum | Belum | Papan AGT | Belum |
| AGT-05 | Persona Owner: ringkasan pagi, tanya jawab | Sebagian (14 Nov 2026): persona Owner memakai tiga tool laporan yang sudah ada (ringkasan hari per toko, penjualan per hari, pesanan menurut status) dan pemilih asisten; ringkasan pagi terjadwal dan lintas persona (pelanggan, pajak) menunggu pengarah antar-persona | PR ini | `tests/agent-persona-evals.test.ts` | Belum | Belum | Papan AGT | Belum |
| AGT-06 | Persona Operasional | Sebagian (14 Nov 2026): pesanan menurut status (`reports_orders_status`, dari pesanan yang sama dengan daftar pesanan Studio, tanpa pesanan uji) dan pemilih asisten; campuran menu terjual, menu sering habis, waktu tiket dapur, dan stok kritis menunggu data dan tool-nya | PR ini | `tests/agent-ops-orders.test.ts`, `tests/agent-persona-evals.test.ts` | Belum | Belum | Papan AGT | Belum |
| AGT-07 | Persona CRM dengan draf kampanye dan persetujuan | Sebagian (14 Nov 2026): empat angka Ringkasan pelanggan, bulan ini dibanding hari yang sama bulan lalu (`reports_crm_month`), hanya jumlah tanpa nama atau kontak, butuh `crm.read`, dan pemilih hanya menampilkan asisten yang boleh dipakai; draf kampanye dan persetujuan menunggu | PR ini | `tests/agent-crm-month.test.ts`, `tests/agent-run-route.test.ts`, `tests/agent-persona-evals.test.ts` | Belum | Belum | Papan AGT | Belum |
| AGT-08 | Persona Kasir/POS (laporan) | Sebagian (14 Nov 2026): pembayaran menurut metode dan pengembalian (`reports_payments`, dari laporan penjualan Studio) dan pemilih asisten; selisih kas per shift dan persetujuan manajer menunggu tool-nya | PR ini | `tests/agent-payments.test.ts`, `tests/agent-persona-evals.test.ts` | Belum | Belum | Papan AGT | Belum |
| AGT-10 | Pengarah antar-persona ("Otomatis" di panel) | Sebagian (14 Nov 2026): pilihan Otomatis mengarahkan pertanyaan ke persona dari kata-katanya (`router.ts`, tanpa panggilan model), hanya ke persona yang boleh ditanya anggota itu; kuota, izin, dan memori mengikuti persona yang dipilih, dan namanya tampil sejak awal aliran. Router berbasis model dan jawaban gabungan beberapa persona menunggu hasil QA | PR ini | `tests/agent-router.test.ts`, `tests/agent-run-route.test.ts`, `tests/agent-stream.test.ts` | Belum | Belum | Papan AGT | Belum |
| AGT-11 | Galeri agen, widget mengambang, hero Beranda, saklar pusat dan toko, Koneksi (rencana `docs/plans/2026-11-15-1380-agentic-v3.md`, papan `desain-agentic-widget`) | Sebagian (15 Nov 2026): saklar pusat dan toko (#1531); menu Agen dengan galeri delapan kartu, pencarian, Riwayat, dan Koneksi (placeholder Segera); kartu membuka panel agen. Widget mengambang, hero Beranda, dan chat dengan kartu pertanyaan menyusul. Ilustrasi persona masih placeholder | Belum | Belum | Belum | Belum | Belum | Belum |
| AGT-09 | Rekonsiliasi (setelah Servana Pay stabil dan `listLevel1` tidak terkunci ke Midtrans) | Ditunda | Belum | Belum | Belum | Belum | Belum | Belum |

## 11. Urutan fase

Fase 0 AGT-00, lalu AGT-01 dan AGT-02 (Keuangan), AGT-03 (Pajak), AGT-04, AGT-05, AGT-06, AGT-07, AGT-08, AGT-09. Setiap fase bisa berhenti dan tetap berguna. Tidak dikerjakan: pasar agent, agent yang menulis harga, agent yang memindahkan uang, suara, agent untuk tamu, kanvas bebas.

## 12. Biaya dan kuota

`biaya/bulan/merchant = Σ (token_masuk × harga_masuk + token_keluar × harga_keluar) × jumlah_run`

Perkiraan Hermes sekitar 800 ribu token per bulan per merchant adalah asumsi yang belum diukur. Laporan token per merchant per persona per bulan ada sejak Fase 0. Kuota per persona, peringatan 80%, dan permintaan tambah kuota mengikuti pola Kak Servi (`src/server/robot/web-quota.ts`). Harga paket Emas (Rp199.000 per toko per bulan) tidak berubah oleh fitur ini; biaya token menjadi bagian dari perhitungan margin Emas, belum diputuskan jika terlampaui.

## 13. Risiko

1. Mastra dan A2UI keduanya muda. Mitigasi: logika bisnis tetap di Server; Fase 0 adalah uji nyata; bila Mastra bermasalah, ganti dengan loop sendiri sekitar 300 baris dengan tool yang sama.
2. Kebocoran antar merchant lewat argumen tool. Mitigasi: aturan 3, `requestContextSchema`, uji dua merchant per plugin.
3. Angka karangan. Mitigasi: aturan 4 dan tautan sumber.
4. Perintah tersembunyi dalam data. Mitigasi: aturan 6.
5. Proyeksi pajak dibaca sebagai nasihat. Mitigasi: bagian 7.
6. Agent menjadi satu-satunya jalan. Mitigasi: aturan 8.
7. Cakupan melebar ke tujuh persona sekaligus. Mitigasi: satu fase satu persona.

## 14. Keputusan terbuka

1. Nama dan avatar persona (desain, Figcraft).
2. Region PostHog (EU atau US) dan tinjauan hukum, sebelum jejak dikirim.
3. Cara menghitung proyeksi jenis pajak selain PB1, setelah akuntan merchant memberi aturannya.
4. Perlu tidaknya model paket di kode (tabel paket) sebelum Fase 1 tayang, atau cukup saklar per merchant.
5. Migrasi `agent_*`: perlu persetujuan owner sebelum ditulis (jalur berisiko). Pertama dibuktikan apakah penyimpanan Postgres Mastra cukup sehingga tabel kita hanya `agent_approvals`, `agent_quotas`, dan `agent_usage`.

## 15. Belum diverifikasi

Mastra di Next 16.3.5 repo ini; API persetujuan tool dan syarat penyimpanan snapshot di Postgres; pengarah antar-persona; memori kerja dan evaluasi; renderer A2UI React tanpa CopilotKit (jalur Mastra ke A2UI hanya ditemukan di materi CopilotKit, lewat AG-UI); spesifikasi A2UI (halaman spesifikasi tidak bisa dibuka saat riset, 13 November 2026). Semuanya dibuktikan atau dicatat di AGT-00.

## 16. Cara memperbarui

Perbarui kartu di bagian 10 dan `docs/ROADMAP.md` bersamaan saat PR dibuka, digabung, atau keputusan berubah. Status ditulis sebagai fakta (nomor PR, issue, head SHA).
