# Integrasi Composio untuk agen Servana (AGT-13)

*18 November 2026. Dokumen rencana. Basis: `src/server/agent/*` per `ac9522bd5`, ADR-120 (model tidak mengetik angka), ADR-116 (kuota dan memori), rencana `2026-11-15-1380-agentic-v3.md`.*

## Problem

Agen Servana hari ini hanya membaca data Studio. Delapan tool, lima persona, semuanya query ke database sendiri. Itu cukup untuk menjawab "penjualan kemarin berapa", tetapi tidak cukup untuk dijual sebagai pegawai: pemilik toko tidak butuh chatbot yang mengulang laporannya, ia butuh sesuatu yang mengerjakan hal di luar Servana.

Yang dibutuhkan di luar Servana, menurut urutan nilai bagi merchant F&B:

1. Laporan masuk ke Google Sheets miliknya, sesuai jadwal.
2. Jam buka dan balasan ulasan di Google Business Profile.
3. Unggahan promo ke Instagram dan Facebook Page.

Ketiganya berbagi satu hambatan yang sama: OAuth aplikasi pihak ketiga. Daftar app Meta, verifikasi bisnis, review permission `instagram_content_publish` dan `pages_manage_posts`, penyimpanan token, refresh token, pencabutan saat merchant berhenti. Itu berminggu-minggu kerja dan bisa ditolak.

## Research

**Apa itu Composio.** Bukan framework agen, bukan pengganti Mastra. Ia lapisan tool dan kredensial: 1.700 toolkit siap pakai, OAuth dikelola, token disimpan dan di-refresh di sisi mereka. Ada provider resmi `@composio/mastra` (v0.10.7, npm) yang mengubah tool Composio menjadi tool Mastra lengkap dengan input dan output schema. Artinya satu baris di `runAgent`:

```ts
const session = await composio.create(merchantId, { toolkits: ["googlesheets"] });
const tools = await session.tools();
new Agent({ ..., tools: { ...persona.tools, ...tools } });
```

**Yang tidak ada di katalog** (dicek satu per satu, 18 Nov 2026, semuanya 404): `gofood`, `grabfood`, `shopee`, `tokopedia`, `accurate`, `jurnal`, `xendit`, `midtrans`. Integrasi yang paling dibutuhkan merchant Indonesia tidak diselesaikan Composio. GoFood dan GrabFood adalah integrasi partner langsung, bukan katalog tool.

**Yang ada** (200): `instagram`, `facebook`, `google_business_profile`, `googlesheets`, `whatsapp`, `telegram`, `slack`, `notion`, `shopify`, `tiktok`.

**Yang redundan untuk kita.** WhatsApp: Servana sudah punya gateway OpenWA sendiri dengan `chooseSender`, kuota, dan idempotency. Telegram: Hermes sudah tersambung native. Email: SMTP sudah ada. Memindahkan ketiganya ke Composio berarti kehilangan kontrol tanpa mendapat apa pun.

**Biaya** (halaman Platform pricing, 18 Nov 2026):

- Hobby $0: 100.000 tool call/bulan, koneksi tak terbatas (1.000 pertama gratis untuk app yang dikelola Composio), 3 member.
- Pro $29/bulan: tambahan $0,0003 per call, koneksi gratis bila memakai OAuth app sendiri.
- Batas yang mengikat: app yang dikelola Composio dipotong 20.000 call/bulan di Hobby, dan dokumentasi mereka menyebutnya "works in production, not built for production scale".

Perkiraan: 100 merchant x 300 panggilan luar/bulan = 30.000 call. Masih di bawah 100.000, tetapi sudah lewat batas 20.000 app terkelola. Pemicu pindah ke OAuth app sendiri dan Pro adalah sekitar 60 merchant aktif. Sebelum itu biayanya nol.

## Principles that apply

- **ADR-120**: model tidak mengetik angka. Ini yang menentukan batas terpenting di bawah.
- **Scope dari sesi, bukan argumen**: `forbiddenInputKeys` di `src/server/agent/tool.ts` melarang `merchantId`, `storeId`, `userId` di schema tool.
- **Read-only by default**: setiap write butuh approval manusia, pola ADR-057.
- **Satu sesi = satu merchant**: `userId` Composio adalah `merchantId`, bukan `membershipId`, karena akun Instagram dan Google milik bisnis, bukan milik staf.
- **Tanpa rahasia di klien**: `COMPOSIO_API_KEY` hanya di server.

## Design

### Batas yang menentukan segalanya: tool Composio hanya untuk menulis

`SLOT_RULES` di `personas.ts` melarang model menulis digit, dan `factsFromTables()` hanya mengenal `ReportTable`. Tool Composio mengembalikan JSON bebas. Kalau tool Composio dipakai untuk **membaca** data, guardrail angka jebol tanpa satu baris kode pun berubah.

Karena itu aturannya satu kalimat: **tool Composio di Servana hanya tindakan (kirim, tulis, unggah, balas), tidak pernah pembacaan data.** Semua pembacaan tetap lewat tool internal yang sudah scoped dan menghasilkan `ReportTable`. Batas ini menghapus kebutuhan menulis adapter tabel untuk setiap toolkit.

Pengecualian yang harus ditangani: ulasan Google punya rating berupa angka. Ulasan dikembalikan sebagai `ReportTable`, bukan sebagai kalimat, sehingga masuk sistem slot yang sudah ada.

### Alur

```
Studio (Next.js)
  └─ /admin/m/[merchant]/agent/connect/[toolkit]   mulai OAuth, redirect ke session.authorize()
  └─ /api/composio/callback                        simpan baris agent_connection
  └─ /admin/m/[merchant]/agent/run                 (sudah ada)
       └─ runAgent()
            └─ new Agent({ tools: { ...persona.tools, ...composioTools } })
                 └─ Composio API (token merchant disimpan di sana)
```

### Data

Satu tabel, bukan lima:

- `agent_connection` — `merchant_id`, `toolkit`, `connected_account_id`, `status`, `created_at`, `revoked_at`. Cermin lokal supaya Studio bisa menampilkan status tanpa memanggil Composio setiap render, dan supaya pencabutan saat offboarding punya jejak.

`agent_approval` baru dibuat di Fase B, saat ada write pertama yang berisiko. Fase A (Sheets) tidak butuh approval: menambah baris ke spreadsheet tidak merusak data Servana.

### Tool yang diekspos

| Toolkit | Tool | Jenis | Approval |
|---|---|---|---|
| googlesheets | `append_rows` | tulis | tidak |
| google_business_profile | `update_hours`, `reply_review` | tulis | ya |
| instagram | `create_post` | tulis | ya |

Tidak ada tool baca. Tidak ada tool yang menyentuh uang.

### Guardrail

1. **`forbiddenInputKeys` tidak berlaku untuk tool Composio.** Fungsi itu hanya jalan di dalam `defineAgentTool()`. Wajib ada satu test yang mengambil JSON schema setiap tool Composio yang diekspos dan memastikan tidak ada key terlarang, memakai ulang daftar `FORBIDDEN_INPUT_KEYS`.
2. **Toolkit difilter per persona.** Jangan `session.tools()` tanpa filter: satu toolkit Instagram bisa 30 sampai 50 tool, dan `maxSteps: 5` di `run.ts` habis sebelum menjawab.
3. **Kuota.** Satu pertanyaan tetap satu unit di `agent_quota`. Panggilan Composio di dalamnya dicatat ke telemetri PostHog yang sudah dipakai, supaya kelihatan merchant mana yang boros. Tabel biaya terpisah baru dibuat kalau kita mulai menagih per panggilan.
4. **Pencabutan.** Saat merchant dihapus atau nonaktif, panggil `connectedAccounts.delete`. Satu hook, tetapi kalau lupa, token merchant menggantung di pihak ketiga.
5. **Env terpisah.** `COMPOSIO_API_KEY` berbeda untuk dev dan prod (project Composio terpisah), masuk Coolify env dua-duanya.

## Units

Tiap unit satu PR kecil ke `development`. Satu toolkit per fase, dan fase berikutnya tidak dimulai sebelum fase sebelumnya lulus QA dev.

**Fase A: Google Sheets (AGT-13a)**

1. `src/server/agent/composio.ts`: client, `composioTools(merchantId, toolkit)`, dan `revokeConnection`. Sekitar 60 baris.
2. Migrasi `agent_connection` (additive).
3. Route `connect/[toolkit]` dan `/api/composio/callback`.
4. Tool `sheets_append`: mengubah `ReportTable` menjadi baris sheet. Satu-satunya tempat dua dunia bertemu.
5. Tab Koneksi: kartu Google Sheets aktif, sisanya tetap "Menyusul".

Deliverable: dari Studio, "kirim laporan penjualan minggu ini ke Google Sheets saya" menghasilkan baris di spreadsheet merchant.

**Fase B: Google Business Profile (AGT-13b)**

6. Tabel `agent_approval` dan dua fungsi: `requestApproval()`, `executeApproved()`.
7. Tool `update_hours` dan `reply_review`, keduanya `requires_approval`.
8. Ulasan dikembalikan sebagai `ReportTable` supaya rating tidak pernah diketik model.

**Fase C: Instagram (AGT-13c)**

9. Tool `create_post` dengan approval, memakai pipeline gambar yang sudah ada di `servana-menu-media`.
10. OAuth app Meta sendiri, karena batas 20.000 call app terkelola.

## Definition of Done

- [ ] Merchant bisa menghubungkan dan mencabut Google Sheets dari Studio; status terlihat setelah reload.
- [ ] Pertanyaan "kirim laporan minggu ini ke Sheets" menulis baris yang angkanya sama dengan tabel di panel.
- [ ] Tidak ada tool Composio yang menerima `merchantId`, `storeId`, atau `userId`; test menolak bila ada.
- [ ] Tidak ada tool Composio yang membaca data untuk dinarasikan; daftar tool per persona hanya berisi tindakan.
- [ ] Setiap write di Fase B dan C punya approval action dan tercatat di audit.
- [ ] Pencabutan koneksi terjadi saat merchant dinonaktifkan.
- [ ] `COMPOSIO_API_KEY` tidak pernah muncul di bundle klien.

## Verification

`npx vitest run tests/agent`, `tsc --noEmit`, `eslint`, QA end to end di Kedai QA Satu dengan akun Google uji, dan satu test yang membandingkan angka di sheet dengan angka di tabel panel untuk periode yang sama.

## Rollout

Migrasi additive. Fase A tidak mengubah perilaku yang ada: tanpa koneksi, tab Koneksi tetap menampilkan "Menyusul" dan agen tetap hanya membaca. Rollback: hapus `COMPOSIO_API_KEY` dari env, dan `composioTools` mengembalikan objek kosong.

## Plan review

- **Koherensi**: satu batas (tool Composio hanya menulis) menghapus kebutuhan adapter tabel, approval generik, dan penanganan angka bebas sekaligus. Itu yang membuat rencana ini kecil.
- **Risiko**: token merchant disimpan di Composio. Butuh DPA (Pro sudah termasuk, self-serve di dashboard) dan satu paragraf di ToS merchant. Kalau kebijakan tidak mengizinkan, alternatifnya Nango self-host, dengan konsekuensi kita menulis wrapper tool sendiri.
- **Risiko**: katalog bisa berubah. Setiap toolkit dibungkus satu file kita sendiri, jadi toolkit yang hilang merusak satu file.
- **Keputusan owner yang masih terbuka**: apakah Sheets masuk paket Emas saja, dan apakah Instagram layak sebelum ada pipeline gambar yang stabil.
