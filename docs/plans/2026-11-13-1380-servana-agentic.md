# Servana Agentic: fondasi dan persona Keuangan dan Pajak (#1380)

PRD: `docs/prd/agentic.md` (AGT-00 sampai AGT-09). Keputusan: ADR-116. Rencana ini memecah **AGT-00** (fondasi) ke unit kecil dan menandai arah AGT-01 sampai AGT-03.

## Problem

Owner ingin persona agent berkeahlian (keuangan, pajak, dan seterusnya) yang menyusun laporan, tabel, dan diagram dari data merchant, dibangun dengan Mastra dan A2UI, masuk paket Emas, mulai dari Keuangan lalu Pajak (termasuk proyeksi pajak). Yang merasakan: owner dan staf keuangan merchant di Studio. Rencana lama di #1194 (Hermes) digantikan.

## Research

Dibaca 13 November 2026, `origin/main` `60a5140`:

- `src/server/reports/approvals.ts`: log baca untuk PIN manajer ("Nothing here writes"), baris `manager_approvals` terikat pesanan, perangkat, dan kasir. Tidak bisa dipakai ulang sebagai persetujuan agent. Persetujuan agent butuh tempat sendiri.
- `src/server/recon/level1.ts`: `listLevel1` terkunci ke `provider_code = 'midtrans'` dan menulis `recon_matches` saat dipanggil (transaksi di tengah fungsi). Bukan tool read-only; rekonsiliasi ditunda ke AGT-09.
- `src/server/robot/web-quota.ts`: pola kuota yang dipakai ulang (pool bulanan per merchant, transaksi bersyarat, `adjust` hanya oleh admin platform).
- `package.json`: tidak ada `zod`, `@mastra/*`, atau `ai`. `engines.node >= 24`; mesin ini Node 22, jadi `npm run check` dijalankan di CI atau di Node 24. Belum ada `node_modules`.
- Tidak ada model paket di kode: kata "Emas" hanya di `src/lib/marketing/*`. Pembatas awal: saklar per merchant oleh admin platform.
- `src/server/ai/*` sudah menjadi sambungan AI repo ini (jalur berisiko). Hari ini `.github/CODEOWNERS` hanya memuat `/src/server/ai/`; modul baru `src/server/agent/` ditambahkan ke CODEOWNERS di unit 2 sebagai jalur berisiko yang sama.
- Dokumentasi Mastra dan A2UI dibaca; daftar yang belum terverifikasi ada di PRD bagian 15.

Klaim #1194 yang tidak bertahan: `listLevel1` dikira read-only; `approvals.ts` dikira bisa dipakai ulang; `/api/internal/*` dikira sudah ada (tidak diperiksa, dan tidak diperlukan bila tool memanggil fungsi Server langsung).

## Principles that apply

`CLAUDE.md`: IDR integer rupiah (D-money), semua query merchant-owned scoped `merchant_id` dan `store_id`, validasi di setiap batas, tidak ada Server Key di browser, TypeScript strict, Server Component default. `docs/principles/data-security.md` (scoping, audit), `testing.md` (uji dua merchant, uji penjaga), `code.md`, `frontend.md`, `ponytail.md` (perubahan terkecil yang lengkap, tanpa pustaka baru untuk beberapa baris kode), dan gerbang kesiapan UI di `docs/prd/README.md` (bagian "Gerbang kesiapan sebelum UI ditulis"). Tanpa pustaka grafik dan tanpa vector DB adalah keputusan rencana ini, bukan aturan ponytail. Aturan owner 13 November: desain di Figcraft dan audit `no-ai-slop` untuk setiap teks pengguna.

## Desain (Figcraft)

Papan **AGT** (panel agent, katalog komponen, keadaan kosong, error, kuota habis, persetujuan, diagram dan tabel dalam 390 px dan desktop) belum ada. Unit 1 sampai 6 tidak memuat UI. Unit UI (AGT-01) menunggu papan dari desainer.

## Units

1. **Bukti Mastra di Next 16.** Tambah `@mastra/core` dan `zod`, satu agent uji tanpa UI, `npm run build` lolos, versi dikunci. Bukti: build hijau; catatan di PR tentang apa yang tidak jalan. Bila gagal: berhenti dan lapor (rencana batal dengan biaya satu PR).
2. **Dasar modul** `src/server/agent/`: tipe `ReportTable` (rupiah integer), `requestContext` dari sesi (merchant, toko, izin), pembungkus `defineAgentTool` yang menolak schema berisi `merchantId`, `storeId`, atau `actorId`. Uji: pemindaian semua tool; tool gagal tertutup tanpa konteks.
3. **Tool awal** `facts.daily` (`src/server/owner-summary/facts.ts`) dan `reports.sales` menjadi `ReportTable`. Uji: dua merchant tidak saling melihat; angka sama dengan halaman laporan.
4. **Penyaji angka (slot).** Narasi memakai `{{fact:id}}`; server mengisi lewat `formatRupiah`. Uji: tidak ada digit di teks bebas di luar slot; angka dari payload.
5. **Unduh CSV dan saklar** (PR pertama): `GET /admin/m/[merchant]/agent/export`, dibangun dari fungsi yang sama dengan tool, di bawah akses sesi; saklar Emas sementara berupa daftar `AGENT_MERCHANT_SLUGS` (`*` untuk semua), karena belum ada model paket di kode. **Route** `POST /admin/m/[merchant]/agent/run` (di pohon Studio seperti unduhan; sebelumnya ditulis `/api/agent/run`; sesi Studio, izin `report.read`, pembatas laju, kuota, saklar paket Emas per merchant) dan **unduh CSV** (`GET`, sesi, merchant, toko, audit). Uji: tanpa sesi ditolak; merchant lain ditolak; CSV cocok dengan tabel.
6. **Kuota dan jejak.** Kuota per merchant per persona per bulan memakai pola `web-quota.ts`; jejak PostHog hanya metadata. Bagian tabel kuota yang butuh migrasi **menunggu kartu persetujuan owner**; sebelum itu, penyimpanan Postgres Mastra dibuktikan cukup atau tidak.
7. **Evaluasi.** Satu set uji otomatis (kepatuhan slot, tool terlarang, tutur persona) yang dipakai juga sebelum mengganti model. Kalimat uji ditulis dengan audit `no-ai-slop`.

Sesudah AGT-00 (rencana terpisah per kartu, masing-masing satu PR atau beberapa): AGT-01 katalog dan panel (menunggu desain), AGT-02 Keuangan, AGT-03 Pajak (rekap dan proyeksi).

## Definition of Done

- [ ] Mastra berjalan di Next 16.3.5 dengan build hijau, atau PR berhenti dengan catatan alasan.
- [ ] Tidak ada tool dengan `merchantId`, `storeId`, atau `actorId` di `inputSchema` (uji pemindaian).
- [ ] `facts.daily` dan `reports.sales` mengembalikan `ReportTable`; uji dua merchant lulus.
- [ ] Model tidak mengetik angka uang: uji slot lulus.
- [ ] Unduh CSV beraudit dan ter-scope.
- [ ] Kuota dan saklar Emas bekerja; tanpa saklar, agent tidak tampil.
- [ ] Tidak ada UI sebelum papan AGT ada di Figcraft.
- [ ] Kartu AGT di `docs/prd/agentic.md` dan `docs/ROADMAP.md` diperbarui bersama PR.

## Verification

`npm run check` (Node 24, di CI); `npx vitest run tests/agent-*.test.ts`; uji dua merchant terhadap database uji; tangkapan layar hanya setelah ada UI.

## Rollout

Tanpa migrasi di unit 1 sampai 5. Variabel lingkungan baru: `AGENT_MERCHANT_SLUGS`; model memakai `ANTHROPIC_API_KEY` dan `AI_ANTHROPIC_BASE_URL` yang sudah dipakai fitur AI lain (tanpa kunci baru) dan `AI_AGENT_MODEL` (bawaan `claude-haiku-5-5`); batas harian sementara `AGENT_DAILY_LIMIT_PER_MERCHANT` (bawaan 200 per merchant per hari, memakai `rate_events` yang ada) sampai tabel kuota unit 6; (daftar merchant yang memiliki agent; kosong berarti tidak ada); model dan kunci dari penyedia yang sudah dipakai (dicatat di PR, nilainya tidak). Agent mati untuk semua merchant sampai admin platform menyalakannya. Migrasi `agent_*` memerlukan kartu persetujuan owner; migrasi tidak pernah diubah setelah diterapkan (aturan repo). Mundur: revert PR lewat PR baru.

## Plan review

Satu putaran terhadap koherensi, kelayakan, dan aturan `CLAUDE.md`:

- Mastra di Next 16 belum terbukti, maka unit 1 sengaja pertama dan boleh membatalkan rencana.
- "Bebas membuat komponen" bertentangan dengan keamanan A2UI; ditafsirkan sebagai katalog terkunci yang kaya (keputusan owner 13 November).
- Proyeksi pajak tidak boleh memakai aturan dari ingatan model; tarif dan dasar dari konfigurasi merchant (PB1 dari aturan biaya yang ada). Jenis pajak lain ditunda sampai akuntan merchant memberi aturannya.
- Jalur berisiko disentuh (`src/server/ai`, migrasi): persetujuan owner untuk migrasi, tinjauan Hermes untuk modul `agent`.
