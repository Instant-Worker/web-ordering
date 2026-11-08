# ORD2-09 (U1): edit menu massal, lapisan data (#1098)

## Problem

Merchant dengan banyak item menu mengubah harga, ketersediaan, kategori, urutan dan nama satu item per satu. Issue #1098 meminta editor seperti spreadsheet: sunting banyak baris sekaligus, tempel dari spreadsheet, tinjau perubahan sebelum simpan, dan perubahan dari AI selalu jadi draf. Rencana ini hanya untuk lapisan data dan validasinya (aksi sunting massal berskop merchant dan cabang, draf perubahan, tempel, riwayat, undo). UI tabel menunggu papan Figcraft «Alur inti» / 3.4 Mode tabel dari thread Desain. Rencana ini hanya menetapkan antarmuka data yang nanti dipakai UI dan tidak menulis kode UI.

Rencana wajib (`process.md`): menyentuh migrasi, harga (uang), dan lebih dari 300 baris.

## Research

Premis issue diperiksa terhadap kode (G2). Hasilnya:

- **«Mode tabel dasar (Fase 0)» tidak ada.** Halaman menu hanya daftar kartu per kategori: `src/app/admin/(app)/m/[merchant]/menu/page.tsx` (bagian kategori di baris 241, `DishRow` di baris 49). Tidak ada `<table>` di folder menu. Rencana onboarding sudah mencatatnya: `docs/plans/2026-10-17-159-onboarding.md:21` ("no table mode exists in `menu/page.tsx`") dan baris 89. ORD0-04 hanya punya desain. Jadi mode tabel dibangun dari nol, bukan dilengkapi.
- **Impor CSV ada, tetapi hanya membuat item baru.** `src/server/menu/csv-draft.ts` membaca kolom nama, harga, kategori, deskripsi (`HEADERS`); `parseCsvRows` memisah kutip dan baris baru, `detectDelimiter` mengenali `;`, `,` dan tab, `parseCsvPrice` membaca "Rp 25.000", "25rb", "25,000.00" (`parseCsvPrice`). Batas 1 MB (`CSV_MAX_BYTES`) dan 300 item (`DRAFT_MAX_DISHES`, `draft.ts:41`). `importMenuDraft` (`src/server/menu/import.ts`) hanya `insertInto("dishes")`; kategori dan pilihan dicocokkan lewat nama, item tidak. Mengimpor sheet yang sama dua kali menggandakan item. Baris tanpa nama dibuang diam-diam (`parseMenuDraft`, `draft.ts`), tanpa daftar galat per baris.
- **Aksi massal yang ada hanya satu:** `addDishesToCategory` (`service.ts:580`), dipakai kotak centang di `page.tsx:322`. Harga, ketersediaan, nama dan urutan hanya bisa diubah per item: `updateDish` (`service.ts:610`, membuka transaksinya sendiri), `saveDishStorePrices` (`store-prices.ts:88`, satu item), `setDishSoldOut` (`store-prices.ts:262`), `moveCategory` (`service.ts:459`). Tidak ada pemindah urutan item di dalam kategori.
- **Model harga.** Harga dasar `dishes.base_price` (bigint rupiah, tingkat merchant). Harga per cabang dan kanal di `store_dish_prices` (PK `store_id, dish_id, channel`; `price` null berarti ikut harga dasar; `is_available` per baris). Aturan "baris kembali ke bawaan dihapus" ada di `saveDishStorePrices`. Batas `PRICE_MAX_RUPIAH = 100_000_000` (`src/lib/menu/price-input.ts:4`). Rp0 harus dikonfirmasi ("Gratis? Ya"): `needsFreeConfirmation` (`src/lib/menu/free-price.ts`), dipakai `updateDish` dan `saveDishStorePrices`.
- **Dua arti "tersedia".** `dishes.is_active` (item hidup di seluruh menu) dan `store_dish_prices.is_available` (habis di cabang dan kanal tertentu, dipakai halaman Stok). Perubahan `is_available` mengantre pemberitahuan cetak ke Counter (`queueAvailabilityNotices`, dipanggil di `store-prices.ts`). Ini jadi risiko di bawah.
- **Izin.** `menu.write` (nama, kategori, kustomisasi, aktif), `menu.price` (harga dasar dan per toko), `menu.availability` (ketersediaan), seeded di `db/migrations/0002_reference_data.sql:33`. Peran Manajer toko hanya punya `menu.read` dan `menu.availability` (`src/server/staff/roles.ts`). Batas cabang staf: `accessibleStoreIds` (`src/server/stores/access.ts:13`); `getDishStorePrices` sudah menyaring cabang dan kanal aktif per anggota. Server action menu lewat `run()` (`menu/actions.ts:93`): cek izin, `trackStaffActionDenied/Rejected`, `trackStaffAction`, lalu `revalidatePath`.
- **Audit dan undo.** `audit()` (`service.ts:108`) menulis `settings_audit_log` (`old_value`/`new_value` JSON, `store_id` opsional). Impor menulis satu baris ringkasan `menu_import` dengan id acak (`import.ts`, akhir fungsi). Undo per item: `undoLastDishChange` (`history.ts:162`) hanya jalan bila perubahan itu masih yang terakhir (`expectedId`, dicek ulang setelah baris dikunci). Pola ini yang dipakai ulang untuk batch.
- **Pola validasi repo:** fungsi parse tulisan tangan yang mengembalikan `Result` (`draft.ts`, `validation.ts`: `parseRupiah`, `parseName`, `isUuid`), tanpa Zod (tidak ada di `package.json`). Rencana ini mengikuti pola itu.
- **Pola AI = draf:** ADR di `docs/DECISIONS.md` (onboarding, 26 Sep 2026: AI mengisi menu, hasilnya draf yang disetujui owner, tidak menebak harga, tidak menambah klaim) dan `ai-suggestions.ts` (`UNVERIFIED_CLAIMS`). Batas harian AI per merchant: jenis `ai_merchant` di `src/server/limits.ts`.
- **Tidak ada cache menu tamu:** `src/app/order` tidak memakai `unstable_cache`/`use cache`; tamu membaca database langsung, jadi harga baru berlaku di penawaran berikutnya. Keranjang bukan reservasi (CLAUDE.md), dan `price_changed` saat checkout sudah ada.
- **Migrasi.** Terakhir di `main`: `0157`. PR #1097 mengambil `0158`. Nomor migrasi diambil oleh PR migrasi pertama yang dibuka (aturan koordinator): rencana ini tidak mengklaim nomor tertentu. Di bawah, `0159` hanya contoh berikutnya yang kosong pada 8 Nov 2026 dan harus dicek ulang terhadap `main` dan PR terbuka saat unit 2 dimulai.
- **Tes yang sudah ada di area ini:** `tests/menu-service.test.ts` (database nyata), `menu-csv-draft.test.ts`, `menu-draft.test.ts`, `menu-import.test.ts`, `menu-history.test.ts`, `store-prices.test.ts`, `menu-validation.test.ts`, `menu-not-sold.test.ts`, `studio-stock.test.ts`, `store-price-form.test.ts`.

## Principles that apply

- `CLAUDE.md`: setiap kueri milik merchant berskop `merchant_id` (dan `store_id`); harga integer rupiah; validasi di batas; tidak ada migrasi terapan yang diubah; `npm run db:types` setelah migrasi; revalidasi harga sebelum bayar tidak berubah.
- `data-security.md`: D1 (skop merchant), D2 (migrasi maju saja), D3 (rupiah integer), D5 (kunci idempotensi), D9 (migrasi tidak mengubah apa yang sudah dilihat tamu: tabel baru kosong), D10 (aksi Studio berada di balik sesi; batas ukuran tetap dicek di server).
- `testing.md`: T1, T3 (jalur gagal untuk jalur berisiko: migrasi, harga, izin), T4 (tes penjaga harus pernah gagal), T5 (data berbentuk Nostro), T6 (suite database jalan sungguhan).
- `code.md`: C1, C3, C4 (aksi tipis), C5 (pakai ulang `parseCsvRows`, `parseCsvPrice`, `updateDish`, `saveDishStorePrices`, `audit`; jangan menulis ulang), C7 (istilah glosarium: merchant, store, channel, dish; di teks Studio "item menu").
- `frontend.md` F6 dan `CONTENT_STANDARDS.md`: tidak mengarang harga, ketersediaan atau klaim makanan. Teks galat Indonesia, tenang, dengan langkah berikutnya.
- ADR-007: menu dimiliki platform dan disunting di Studio.

## Desain (Figcraft)

Desain selesai 8 Nov 2026: papan «ROB U1» (9 frame) di FigCraft «Refactor UI Order» dan ringkasannya di `/mnt/project-files/servana-design/fase-berikutnya/README.md`; melanjutkan papan «Alur inti» / 3.4 Mode tabel. Frame: sel diubah langsung, ubah harga massal, tempel dari spreadsheet (status siap, perlu dicek, salah, dilewati), tinjau perubahan, draf AI, keadaan (konflik, sebagian gagal, hanya baca, filter kosong, keluar dengan perubahan), HP (mode pilih, sheet ubah harga, tinjau). Rencana ini diselaraskan dengan papan itu (lihat Keputusan PM, pembaruan dari desain). UI tetap di PR terpisah; bagian «Antarmuka data untuk UI» adalah kontrak yang dipakai UI.

## Keputusan rancangan

1. **Tidak ada yang tersimpan sebelum «Tinjau perubahan».** Sel yang diubah, pilihan baris dan hasil tempel hidup di browser. Baru saat «Tinjau perubahan» browser mengirim operasi dan server menghitung pratinjau diff **tanpa menyimpan apa pun** (`previewBulk`, tanpa baris database). «Terapkan» mengirim operasi yang sama dengan hash pratinjau; hash hanya menjaga bahwa yang diterapkan sama dengan yang ditinjau. Batch ditulis saat terapkan, langsung berstatus `applied`.
2. **Draf AI terpisah dari Simpan biasa, dan AI tidak pernah menerapkan.** Hanya saran AI yang disimpan sebagai draf (`menu_bulk_batches`, `source = 'ai'`, `status = 'draft'`, berlabel «saran AI», kedaluwarsa 7 hari). Kode di `src/server/ai` boleh membuat saran, tidak boleh menerapkan; tes penjaga memindai `src/server/ai` agar tidak mengimpor fungsi terap. Owner membuka saran di layar tinjau yang sama dan menerapkannya lewat `applyBulk` yang sama (dengan `suggestionId`). Saran AI hanya boleh menyentuh ketersediaan dan kategori, tidak menghapus, dan ditolak bila memuat harga, nama, urutan atau kode (ADR onboarding: AI tidak menebak harga; harga berubah hanya lewat aturan harga yang diketik pemilik, Keputusan PM atas pertanyaan dari desain 1).
3. **Hanya item yang sudah ada.** Sunting massal tidak membuat dan tidak menghapus item. Baris yang tidak cocok berstatus «dilewati» ("Item tidak ditemukan", dengan penunjuk ke Impor menu), tidak pernah dibuat baru, dan tidak menghalangi baris lain. Membuat item tetap di Impor menu.
4. **Terapkan per baris, bukan semua atau tidak sama sekali (diselaraskan dengan frame «sebagian gagal»).** Setiap baris diterapkan dalam savepoint di satu transaksi. Baris yang konflik (nilai sekarang beda dari yang ditinjau) tidak ditulis dan dilaporkan dengan siapa dan kapan mengubahnya; baris lain tetap tertulis. Galat database tak terduga membatalkan seluruh transaksi. Baris berstatus «salah» tidak pernah ikut; baris «dilewati» (item tidak ditemukan) tidak pernah dibuat; baris «perlu dicek» ikut hanya setelah owner mengonfirmasinya.
5. **Batch menyimpan sendiri nilai lama dan baru** (`applied_ops`), sehingga undo tidak bergantung pada pembacaan `settings_audit_log`.

### Kolom yang boleh disunting

| Kolom | Tabel sumber | Izin | Catatan |
| --- | --- | --- | --- |
| `name`, `nameEn` | `dishes.name`, `name_en` | `menu.write` | `parseName` (maks `NAME_MAX_LENGTH` 120); `nameEn` kosong menghapus, tidak diisi menjaga nilai lama (aturan `readEnglishField`) |
| `basePrice` | `dishes.base_price` | `menu.price` | integer rupiah, 0 sampai `PRICE_MAX_RUPIAH`; Rp0 butuh konfirmasi per baris |
| `storePrice` (per `storeId` + `channel`) | `store_dish_prices.price` | `menu.price` | `null` berarti ikut harga dasar; hanya cabang yang boleh dikelola anggota dan kanal yang aktif |
| `isAvailable` (per `storeId` + `channel`) | `store_dish_prices.is_available` | `menu.availability` | arti "habis/ada" di cabang dan kanal |
| `isActive` | `dishes.is_active` | `menu.write` | item hidup di seluruh menu |
| `categoryIds` | `category_dishes` | `menu.write` | mengganti himpunan kategori; kategori harus milik merchant; tidak membuat kategori baru dari tempel (salah ketik tidak boleh jadi kategori) |
| `position` | `category_dishes.sort_order` | `menu.write` | posisi 1-based di satu kategori; server menomori ulang rapat 0..n-1, item yang tidak disebut menjaga urutan relatifnya |
| `sku`, `plu` («Kode kasir», editor item bagian «Kode kasir & POS») | `dishes.sku`, `plu` | `menu.write` | `parseCode` (huruf, angka, titik, strip, garis bawah; maks `CODE_MAX_LENGTH` 64); sel kosong tidak mengubah, "-" menghapus; kode yang sudah dipakai item lain di merchant atau dobel di dalam satu tempel berstatus «salah» (`duplicate_code`; indeks unik `dishes_sku_uq`, `dishes_plu_uq`, galat database dipetakan `friendlyDbError`); tingkat merchant |

Tidak di versi pertama: deskripsi, warna Counter, harga terbuka, stok, grup dan harga pilihan kustomisasi, "tidak dijual di cabang" (`store_dish_not_sold`), foto, urutan kategori (sudah ada `moveCategory`), seret-lepas (kandidat U2).

Aturan izin: setiap kolom dicek di dua tempat, saat draf dibuat dan saat diterapkan (penerap bisa orang lain dengan peran lain). Draf yang memuat kolom di luar izin penerap ditolak seluruhnya dengan pesan "Akun Anda tidak punya izin mengubah <kolom>." Draf yang memuat kolom tingkat merchant (nama, harga dasar, kategori, aktif, urutan) hanya boleh dibuat dan diterapkan anggota tanpa batas cabang (`accessibleStoreIds` mengembalikan `null`), karena satu baris mengubah semua cabang. Ini lebih ketat daripada editor satu item (yang tidak mengecek batas cabang untuk harga dasar); keputusan PM 8 Nov 2026, lihat Keputusan PM. Kolom tingkat cabang (harga per cabang dan kanal, ketersediaan) tetap boleh untuk staf terbatas cabang, hanya di cabang mereka.

### Skop merchant dan cabang

Semua kueri membawa `merchant_id` dari `Actor`, tidak pernah dari isi draf. Baris yang menyebut `dishId`, `categoryId` atau `storeId` milik merchant lain diperlakukan sama dengan "tidak ditemukan" (tidak membocorkan keberadaan). `storeId` + `channel` divalidasi terhadap `getDishStorePrices` (cabang aktif, kanal aktif, dalam batas anggota), persis seperti editor satu item.

## Antarmuka data untuk UI

Semua di `src/server/menu/bulk/`. Bentuk di bawah adalah kontrak; nama final boleh bergeser saat dibangun asalkan UI diberi tahu lewat PR.

```ts
type BulkSource = "table" | "paste" | "csv" | "ai";
type BulkStatus = "draft" | "applied" | "discarded" | "undone";   // "draft" hanya untuk saran AI

interface DishPatch {
  name?: string;
  nameEn?: string | null;
  basePrice?: number;            // integer rupiah
  isActive?: boolean;
  categoryIds?: string[];
  position?: { categoryId: string; index: number };
  sku?: string | null;           // «Kode kasir»; null menghapus
  plu?: string | null;
}
interface StorePatch {
  storeId: string;
  channel: string;
  price?: number | null;         // null = ikut harga dasar
  isAvailable?: boolean;
}
interface BulkRowOp {
  rowRef: string;                // "baris 7" dari tempel, atau id baris tabel
  dishId: string;
  dish?: DishPatch;
  stores?: StorePatch[];
  freeConfirmed?: string[];      // "dish" atau "<storeId>:<channel>" yang Rp0-nya dikonfirmasi
  checkConfirmed?: boolean;      // owner mengonfirmasi baris «perlu dicek»
}
/** Status baris di papan ROB U1. */
type RowStatus = "ready" | "check" | "error" | "skipped";   // siap, perlu dicek, salah, dilewati
interface RowIssue {
  rowRef: string;
  column: string | null;
  code: "not_found" | "ambiguous_name" | "bad_value" | "price_uncertain" | "free_unconfirmed"
      | "unknown_category" | "unknown_store" | "no_permission" | "duplicate_row" | "stale" | "duplicate_code" | "price_unchanged";
  message: string;               // Indonesia, siap tampil
  /** Hanya untuk "stale": siapa dan kapan terakhir mengubah (dari settings_audit_log). */
  conflict?: { by: string | null; at: string };
}
interface BulkPreview {
  hash: string;                  // dikirim kembali saat terapkan
  rows: { rowRef: string; dishId: string | null; dishName: string | null;
          status: RowStatus;     // error tidak pernah ikut; skipped tidak pernah dibuat baru; check ikut setelah dikonfirmasi
          changes: { field: string; storeId?: string; channel?: string; before: unknown; after: unknown }[];   // before = «tadinya»
          issues: RowIssue[] }[];
  summary: { total: number; ready: number; check: number; error: number; skipped: number; changes: number; byField: Record<string, number> };
}
/** Ubah harga massal (bilah massal). Semua hitungan integer; persen dalam basis poin (1050 = 10,5%). */
interface PriceRule {
  mode: "percent_up" | "percent_down" | "set";
  value: number;                 // basis poin, atau rupiah untuk "set"
  round?: { to: 100 | 500 | 1000; direction: "nearest" | "up" | "down" };
  target: { kind: "base" } | { kind: "store"; storeId: string; channel: string };
}
```

Fungsi (semua menerima `db`, `actor`, dan set izin; tipis, tanpa UI):

- `listMenuTable(db, actor, { storeId? })` mengembalikan `{ rows: MenuTableRow[], editable: Record<field, boolean> }`. Baris: id, nama, `nameEn`, `basePrice`, `isActive`, kategori, posisi, harga dan `isAvailable` per cabang dan kanal yang boleh dilihat anggota. `editable` per kolom dihitung dari izin (`menu.write`, `menu.price`, `menu.availability`) dan batas cabang, supaya UI bisa menampilkan hanya-baca. Satu sumber untuk mode Kartu (HP) dan Tabel (jaringan). Ekspor teks lewat `guardFormula` (`src/server/csv/formula.ts`).
- `parsePaste(db, actor, { text, mapping? })` mengembalikan `{ mapping, ops: BulkRowOp[], rows: status awal per baris, issues }`; hanya membaca, tidak menyimpan. Menjawab layar «cocokkan kolom dan baris».
- Pembuat operasi untuk bilah massal (murni, tanpa tulis): `buildPriceRuleOps(db, actor, { dishIds, rule })` dengan `previewPriceRule(rule, prices)` untuk «contoh hasil»; `buildSoldOutOps(...)` («Tandai habis», semua kanal aktif satu cabang); `buildMoveCategoryOps(...)` («Pindah kategori»); `buildCopyToStoreOps(db, actor, { fromStoreId, toStoreId, dishIds, fields })` («Salin ke cabang»; kanal yang tidak aktif di cabang tujuan berstatus «dilewati»).
- `previewBulk(db, actor, { source, ops })` mengembalikan `BulkPreview`. Tanpa penyimpanan (keputusan 1).
- `applyBulk(db, actor, { source, ops, previewHash, skipRows?, idempotencyKey, suggestionId? })` mengembalikan `{ batchId, applied: n, conflicts: RowIssue[], skipped: n, alreadyApplied }`.
- Saran AI (terpisah dari Simpan biasa): `createAiSuggestion(db, actor, { ops })` (dipanggil kode AI; hanya menyimpan draf), `listAiSuggestions`, `openAiSuggestion(db, actor, id)` (pratinjau terhitung ulang), `discardAiSuggestion`. Terapkan lewat `applyBulk` dengan `suggestionId`.
- `undoBulkBatch(db, actor, { batchId, idempotencyKey })` mengembalikan `{ undoneRows, skippedRows: RowIssue[] }`.
- `listBulkBatches(db, actor, { limit, cursor })` untuk riwayat.

Server action (tipis, `C4`) di `src/app/admin/(app)/m/[merchant]/menu/bulk/actions.ts` memakai `run()`: `previewBulkAction`, `applyBulkAction`, `discardAiSuggestionAction`, `undoBulkBatchAction`. Aksi hanya ada setelah UI siap dipasang; dibangun di PR terakhir.

### Ubah harga massal

`PriceRule` dihitung dengan bilangan bulat saja (tanpa `Number` pecahan): `baru = harga + bulatkan_setengah_ke_atas(harga x basisPoin / 10000)` untuk naik, mirip untuk turun. Pembulatan ke 100, 500 atau 1.000 (terdekat, atas, bawah). Hasil dijepit 0 sampai `PRICE_MAX_RUPIAH`; hasil 0 butuh konfirmasi Rp0; hasil sama dengan harga lama tidak menghasilkan perubahan (`price_unchanged`, «dilewati»). Aturan pada harga cabang hanya menyentuh baris yang sudah punya harga cabang sendiri; baris yang ikut harga dasar berstatus «dilewati» (aturan tidak diam-diam membuat harga cabang baru).

### Tempel dari spreadsheet

- Teks dari Sheets/Excel tiba sebagai TSV. Pakai `parseCsvRows` apa adanya; ekspor `detectDelimiter` dan pastikan tab menang (hari ini dipilih dari jumlah pemisah terbanyak di baris pertama, tanpa mengutamakan tab). Tes: satu kolom saja, kolom bernama berisi koma, dan sel berkutip.
- **Kunci baris:** kolom `id` (uuid dari salinan `listMenuTable`) atau kolom nama. Pencocokan nama tidak peka huruf dan hanya di item menu `kind = 'item'` yang belum dihapus. Nama ganda memberi galat `ambiguous_name`, tidak menebak.
- **Pemetaan kolom:** server menebak lewat sinonim judul (seperti `HEADERS` di `csv-draft.ts`, ditambah "tersedia", "aktif", "urutan", "kategori"; kolom harga per cabang memakai judul "Harga <nama cabang> <kanal>" yang dihasilkan `listMenuTable`) dan mengembalikan `mapping` agar UI bisa menampilkannya dan owner mengoreksi. Kolom tidak dikenal dilewati dengan peringatan, tidak dibuang diam-diam.
- **Nilai:** harga lewat `parseCsvPrice` lalu `PRICE_MAX_RUPIAH`; angka 1 sampai 999 diberi `price_uncertain` dan harus dikonfirmasi per baris (aturan `flagUncertainPrices`, "25" bisa Rp25 atau Rp25.000). Rp0 butuh `freeConfirmed`. Ketersediaan: "ya/tidak/tersedia/habis/1/0/true/false". Sel kosong berarti tidak diubah, kecuali kolom `storePrice` yang isinya "-" atau "ikut dasar" berarti `null`.
- **Status per baris** (papan ROB U1): «siap» (tanpa masalah), «perlu dicek» (peringatan seperti `price_uncertain` atau Rp0 belum dikonfirmasi; ikut hanya setelah owner mengonfirmasi), «salah» (nilai tidak valid, izin kurang, nama ganda; tidak pernah ikut), «dilewati» (item tidak ditemukan; tidak pernah dibuat baru). Setiap masalah satu `RowIssue` dengan nomor baris sheet asli (judul = baris 1). Satu baris bermasalah tidak membatalkan baris lain.
- **Tidak ada formula:** teks yang dimulai `= + - @` dibaca sebagai teks biasa (nama), tidak pernah dievaluasi; ekspor tetap lewat `guardFormula`.

### Batas ukuran

Konstanta di `src/server/menu/bulk/limits.ts` (ASUMSI sampai ukuran menu Nostro dan merchant berikutnya dicek):

| Batas | Nilai |
| --- | --- |
| Teks tempel | 256 KB |
| Baris per tinjau | 500 |
| Perubahan (baris x kolom) per tinjau | 3.000 |
| Kolom per tempel | 40 |
| Panjang satu sel | 500 karakter |
| Saran AI terbuka per merchant | 20 |
| Umur saran AI | 7 hari (`expires_at`) |

Dicek di server sebelum parsing penuh; lewat batas berarti galat jelas ("Terlalu panjang. Maksimal 500 baris sekali tempel. Pecah jadi beberapa tempel."), bukan dipotong diam-diam.

### Idempotensi dan konkurensi

- Terapkan: `unique (merchant_id, idempotency_key)` pada baris batch yang ditulis saat terapkan; kunci yang sama mengembalikan hasil pertama dengan `alreadyApplied: true` tanpa menulis ulang. Saran AI: perpindahan status `draft` ke `applied` lewat `UPDATE ... WHERE id = $1 AND status = 'draft' RETURNING` di transaksi yang sama, sehingga satu saran hanya diterapkan sekali.
- Undo memakai pola yang sama (`undoes_batch_id` unik per batch asal).
- Saat terapkan: kunci baris `dishes` dengan `FOR UPDATE` berurutan menurut id (menghindari kebuntuan, `40P01` sudah dipetakan di `friendlyDbError`). Tiap baris dalam savepoint: bandingkan nilai lama tiap perubahan dengan `expected` yang dikirim dari pratinjau; beda berarti baris itu `stale` (konflik) dan tidak ditulis, dengan `conflict.by`/`conflict.at` dari baris `settings_audit_log` terbaru item itu. Baris lain tetap tertulis (frame «sebagian gagal»). Hash pratinjau hanya memastikan operasi yang diterapkan sama dengan yang ditinjau.

### Undo dan riwayat

- `undoBulkBatch` membalik tiap perubahan **hanya bila nilai sekarang masih sama dengan nilai yang batch tulis** (sama dengan aturan "tidak menimpa perubahan yang lebih baru" di `undoLastDishChange`). Baris yang sudah berubah lagi dilewati dan dilaporkan sebagai `stale`; sisanya dibalik. Undo itu sendiri adalah batch baru (`source = 'undo'`-nya ada di `undoes_batch_id`) sehingga bisa di-undo balik. Izin undo sama dengan izin kolom yang dibalik.
- Penerapan memakai satu fungsi di dalam transaksi untuk tiap baris: `updateDish` dipecah jadi `updateDishIn(trx, ...)` yang dipakai `updateDish` dan batch (tidak ada jalur tulis kedua), dan penulisan `store_dish_prices` memakai potongan `saveDishStorePrices` yang sama. Tiap baris menulis `settings_audit_log` dengan bentuk yang sama seperti editor satu item (`dishes` dengan snapshot lengkap dan `categoryIds`; `store_dish_prices` dengan `store_id`), ditambah satu baris `menu_bulk_edit` (record_id = id batch; jumlah baris, perubahan, sumber), seperti `menu_import`. Dengan begitu "Riwayat" per item dan "Batalkan" per item di editor tetap bekerja; `describeHistoryRow` (`src/lib/menu/history.ts`) belajar menjelaskan `menu_bulk_edit`. Tes memastikan `undoLastDishChange` masih membaca baris yang ditulis batch.
- `listBulkBatches` mengembalikan id, waktu, siapa (nama anggota seperti `dishHistory`), sumber, jumlah baris dan perubahan, status.

### Migrasi `menu_bulk_batches` (nomor diambil saat PR migrasi dibuka)

Satu tabel baru, kosong, tanpa mengubah tabel yang ada (D9). Kolom: `id uuid pk`, `merchant_id uuid not null references merchants`, `created_by uuid` (anggota; null untuk admin platform), `source` (check `table/paste/csv/ai/undo`), `status` (check `draft/applied/discarded/undone`; `draft` hanya untuk saran AI, batch manusia ditulis saat terapkan sebagai `applied`), `idempotency_key text not null`, `ops jsonb not null` (array), `issues jsonb`, `preview_hash text`, `applied_ops jsonb` (perubahan dengan nilai lama dan baru), `row_count int`, `change_count int`, `undoes_batch_id uuid references menu_bulk_batches`, `created_at`, `expires_at`, `applied_at`, `applied_by`, `undone_at`, `undone_by`. Indeks: `unique (merchant_id, idempotency_key)`, `unique (undoes_batch_id) where not null`, `(merchant_id, created_at desc)`. Check: `status = 'applied'` mensyaratkan `applied_at` dan `applied_ops` terisi. Tidak menyentuh `settings_audit_log` (tabel yang ditulis terus; lihat catatan `0049`). Berjalan saat start (ADR-031); tidak ada perubahan DB produksi manual. Setelahnya `npm run db:types`.

### Audit, telemetri

- Audit: seperti di atas. Isi operasi (nama, harga) hanya ada di `ops`/`applied_ops`; tidak ada rahasia atau data tamu.
- Telemetri (pola `menu/actions.ts`): `StudioAction` baru `menu_bulk_previewed`, `menu_bulk_applied`, `menu_ai_suggestion_discarded`, `menu_bulk_undone` lewat `run()`, dan satu peristiwa server `studio.menu_bulk_applied` `{ merchant_id, source, row_count, change_count, field_count, store_count }` di `src/lib/telemetry/events.ts` (tanpa nama atau harga). Ditolak karena izin atau input memakai `trackStaffActionDenied`/`Rejected` yang ada.

## Units

Setiap unit satu PR yang menuju `main`, berurutan (tidak bertumpuk, `git.md` P4), masing-masing di bawah sekitar 1.000 baris selain `types.ts`.

1. **Rencana ini** (PR dokumen: rencana, kartu ORD2-09, satu baris ROADMAP). Tidak ada kode.
2. **Migrasi dan jenis operasi.** `db/migrations/<nomor berikutnya>_menu_bulk_batches.sql`, `src/server/db/types.ts` (`npm run db:types`), `src/server/menu/bulk/ops.ts` (tipe di atas termasuk `RowStatus`, parser `parseBulkOps` bergaya `draft.ts`, `limits.ts`, aturan izin per kolom). Tes: `tests/menu-bulk-ops.test.ts` (nilai buruk, pecahan, negatif, di atas batas, id merchant lain, kolom di luar izin, `source: ai` dengan harga) dan `tests/menu-bulk-migration.test.ts` (kendala tabel, unik kunci idempotensi, check status).
3. **Pembaca tabel dan tempel.** `bulk/table.ts` (`listMenuTable`, skop cabang) dan `bulk/paste.ts` (TSV/CSV, pemetaan kolom, `RowIssue`, status baris), `bulk/price-rule.ts` (`PriceRule`, `previewPriceRule`, pembuat operasi bilah massal); ekspor `detectDelimiter` dengan prioritas tab. Tes: `tests/menu-bulk-paste.test.ts` (kode SKU/PLU ganda di tempel dan terhadap item lain, TSV dari Sheets, `;` dari Excel Indonesia, sel berkutip, baris kosong, "25", "Rp 25.000,-", nama ganda, nomor baris asli, formula di sel), `tests/menu-bulk-table.test.ts` (database: anggota terbatas cabang tidak melihat cabang lain; merchant lain tidak terbaca). Tes tambahan: `tests/menu-bulk-price-rule.test.ts` (persen naik/turun, pembulatan 100/500/1000, setengah ke atas, tanpa pecahan, jepit 0 dan batas atas, hasil sama dilewati, harga cabang yang ikut dasar dilewati, `salin ke cabang` dengan kanal tidak aktif).
4. **Tinjau dan terapkan.** `bulk/service.ts`: `previewBulk` (tanpa tulis), `applyBulk` (savepoint per baris); pecah `updateDish` jadi `updateDishIn`. Tes (database, T3): `tests/menu-bulk-apply.test.ts`: diff sesuai data; hash beda ditolak; nilai lama beda (`stale`); izin per kolom saat buat dan saat terapkan; anggota terbatas cabang ditolak untuk kolom merchant dan untuk cabang lain; Rp0 tanpa konfirmasi; atomik (satu baris gagal, tidak ada yang tertulis); terapkan dua kali (satu hasil, satu set baris audit); dua terapkan serentak; dua draf dengan kunci sama; 500 baris selesai dalam batas waktu tes; urutan dirapatkan; `updateDish` lama tetap lulus `menu-service.test.ts`. Tambahan dari desain: konflik melaporkan siapa dan kapan (`conflict`); sebagian gagal menulis baris lain; `previewBulk` terbukti tidak menulis apa pun (hitung baris tabel sebelum dan sesudah).
5. **Undo, riwayat, saran AI.** `bulk/undo.ts`, `listBulkBatches`, `describeHistoryRow` untuk `menu_bulk_edit`. Tes: `tests/menu-bulk-undo.test.ts` (balik penuh; baris yang berubah lagi dilewati; undo ganda; undo balik; `undoLastDishChange` membaca baris batch), tes penjaga `tests/menu-bulk-ai-guard.test.ts` yang memindai `src/server/ai` agar tidak mengimpor `applyBulkDraft` dan sudah pernah gagal (T4). `createAiSuggestion` dan kawan-kawannya: hanya ketersediaan dan kategori, tolak harga/nama/urutan/hapus, kedaluwarsa 7 hari, terapkan hanya lewat `applyBulk`.
6. **Server action, izin Studio, telemetri.** `menu/bulk/actions.ts` (`previewBulkAction`, `applyBulkAction`, `discardAiSuggestionAction`, `undoBulkBatchAction`), entri `StudioAction` dan peristiwa baru. Tes: `tests/menu-bulk-actions.test.ts` (tanpa izin: pesan dan `action_denied`; galat input: `action_rejected`; sukses: `trackStaffAction` dan `revalidatePath`). Aksi baru dipasang oleh PR UI sesudah papan Figcraft selesai.

7. **Layar Studio.** `menu/table/page.tsx` (halaman «Edit menu massal», tautan dari halaman Menu), `BulkMenuTable`, `BulkReview`, `BulkPaste`, `BulkHistory` di `src/components/admin/`, `src/lib/menu/bulk-edits.ts` (model sel yang diubah, pembuat operasi, kalimat perubahan), `bulk-menu.css`. Lihat «Layar (unit 7)».

Percepatan owner (8 Nov 2026): aturan «PR kecil» ditiadakan untuk putaran ini; unit 3, 5, 6 dan 7 digabung dalam satu PR ke `main`. Urutan commit tetap per unit supaya bisa ditinjau berurutan.

Di luar rencana ini: pembuat draf AI (ROB/menu) tidak termasuk (Keputusan PM 5).

## Layar (unit 7)

Papan «ROB U1» (9 frame). Semua yang tampil di layar sudah punya tes server di unit sebelumnya; layar tidak punya aturan sendiri, hanya memanggil `previewBulkAction`, `applyBulkAction` dan kawan-kawannya.

### Alur per persona

- **Pemilik kafe 1 sampai 5 outlet (izin penuh).** Menu → «Edit massal» → centang beberapa item → «Ubah harga» (naik 10 %, pembulatan 100) → contoh hasil → «Tinjau perubahan» (setiap baris «tadinya» → baru) → «Terapkan N item» → pesan «N item disimpan» → Riwayat → «Batalkan» bila salah. Tidak ada yang tersimpan sebelum Terapkan.
- **Manajer toko (hanya `menu.availability`, dibatasi cabang).** Kolom lain tampil sebagai teks. Memilih cabang, mengubah «Tersedia» atau «Habis» per sel atau lewat «Tandai habis» untuk item terpilih, meninjau, menerapkan. Kolom tingkat merchant tidak bisa disunting dan server menolaknya juga.
- **Pemilik di ponsel.** Tampilan Tabel hanya baca; tampilan Kartu memuat harga, ketersediaan, kategori dan aktif per item dengan target sentuh 40 px. Ubah harga dan tinjau memakai panel yang sama.
- **Pemilik yang punya spreadsheet.** «Tempel dari spreadsheet» → cocokkan kolom → status tiap baris (Siap, Perlu dicek, Salah, Dilewati) → «Tinjau perubahan».
- **Pemilik membuka saran AI.** Riwayat dan saran → «Buka dan tinjau» → layar tinjau berlabel «Saran AI» → Terapkan atau «Buang saran».

### Kasus tepi yang ditangani

Offline (tombol simpan nonaktif, perubahan tetap di layar); dua orang mengubah item yang sama (baris `stale`, siapa dan kapan); sebagian gagal (baris lain tersimpan, yang gagal dirinci); terapkan dua kali (kunci idempotensi per percobaan, hasil «sudah tersimpan»); Rp0 dan harga di bawah Rp1.000 (kotak «Saya sudah memeriksa» per item sebelum ikut); filter tanpa hasil; tanpa izin (kolom jadi teks, halaman memberi tahu bila tidak ada izin sama sekali); keluar dengan perubahan belum tersimpan (peringatan `beforeunload`); buang semua dengan konfirmasi; undo yang sebagian dilewati.

### Aksesibilitas (frontend.md)

Setiap sel punya nama yang menyebut kolom dan item; panah, Tab, Enter dan Esc berpindah antar sel; setiap perubahan diumumkan lewat wilayah `aria-live` dan perubahan tampil sebagai kalimat «diubah dari … menjadi …» di tinjau; status selalu kata, bukan hanya warna; sel yang diubah berbingkai kuning dan memuat teks «tadinya»; fokus terlihat 3 px; target sentuh 40 px; gerak berkurang dihormati; tidak ada gulir horizontal halaman di 390 px (tabel menggulir di dalam wadahnya, tampilan Kartu dipakai di bawah 720 px).

### Pengukuran

Sasaran ujian pengguna: pemilik menaikkan harga 10 menu sebesar 10 % dalam kurang dari 3 menit tanpa bantuan, nol galat simpan, dan «Tinjau perubahan» terbuka pada 100 % penyimpanan (dihitung dari `menu_bulk_previewed` terhadap `menu_bulk_applied`; terapkan tidak bisa dijalankan tanpa pratinjau). Peristiwa ada di `docs/TELEMETRY.md`.

### Manual

`docs/manual/ordering/edit-menu-massal.md`, ditulis dari layar ini dan terdaftar di `docs/manual/INDEX.md`.

## Asumsi

- Batas ukuran (500 baris, 3.000 perubahan, 256 KB) adalah tebakan; ukuran menu Nostro dan merchant lain belum dicek. Dikonfirmasi lewat hitungan item per merchant di database (hanya baca) sebelum unit 2.
- Penerapan 500 baris dalam satu transaksi dengan savepoint per baris dan perulangan per baris (seperti `importMenuDraft`, 300 item) cukup cepat. Diukur di unit 4; bila lambat, tulis dalam kelompok kueri.
- Saran AI yang kedaluwarsa tidak dihapus di versi pertama (barisnya kecil). Pembersihan bisa menyusul lewat tick yang ada.
- Tempel, tabel dan bilah massal sama-sama menghasilkan `BulkRowOp[]`; satu tinjau berisi satu sumber.
- Pencocokan baris tempel lewat nama cukup untuk merchant yang namanya unik; yang punya nama ganda memakai kolom `id`.

## Keputusan PM (8 Nov 2026)

Tiga pertama dari PM ordering; tiga terakhir diputuskan engineering dengan praktik terbaik dan bisa diubah PM kapan saja.

1. **Kolom tingkat merchant hanya untuk staf tanpa batas cabang.** Nama, harga dasar, kategori, aktif dan urutan: draf yang memuatnya dibuat dan diterapkan hanya oleh anggota yang `accessibleStoreIds` mengembalikan `null`. Staf terbatas cabang tetap boleh mengubah harga per cabang dan kanal serta ketersediaan di cabangnya sendiri. Editor satu item tidak diubah.
2. **Ketersediaan lebih dari 10 item per cabang mengirim satu ringkasan ke Counter.** Sampai 10 item per cabang dalam satu batch, pemberitahuan per item seperti editor satu item (`queueAvailabilityNotices`). Di atas 10, batch mengantre satu pemberitahuan ringkasan per cabang (jumlah item habis dan jumlah tersedia lagi, nama cabang, nama pengubah), bukan satu per item. Dokumen cetak ringkasan butuh jenis baru di `queueAvailabilityNotices`/`printing.ts` (hari ini hanya `availability_notice` dengan satu `dishName`). Unit 4 memeriksa apakah Counter Android mencetak jenis baru tanpa rilis; bila perlu rilis, ringkasan dicetak memakai jenis yang ada dengan `dishName` berisi "N item" sampai Counter dirilis. Ini ASUMSI untuk dicek.
3. **Undo sebagian.** Baris yang sudah berubah lagi dilewati, sisanya dibalik, dan hasilnya melaporkan jumlah yang dibalik dan jumlah yang dilewati beserta `RowIssue` `stale` per baris. Undo tanpa satu pun baris yang bisa dibalik tidak membuat batch dan mengembalikan galat. Tidak berubah oleh desain; frame «sebagian gagal» untuk terapkan memakai prinsip yang sama.
4. **Baris galat saat terapkan (praktik terbaik; diganti oleh desain).** Versi awal: terapkan ditolak sampai baris galat ditandai lewati. Diganti 8 Nov 2026 mengikuti papan ROB U1: baris «salah» tidak pernah ikut dan tidak menghalangi; jumlahnya tampil di tinjau; «perlu dicek» ikut hanya setelah dikonfirmasi.
5. **Harga di saran AI (dikonfirmasi PM 8 Nov 2026).** Saran AI tidak memuat harga; parser menolaknya. Harga berubah hanya lewat aturan harga yang diketik pemilik.
6. **Harga pilihan kustomisasi (`price_delta`) dan "tidak dijual di cabang" (praktik terbaik).** Di luar versi pertama. Alasannya: pilihan bisa dipakai bersama banyak item (grup bersama) sehingga satu sel tabel mengubah banyak item, dan itu butuh desain sendiri. Dicatat sebagai kandidat lanjutan, bukan dikerjakan di U1.


### Pembaruan dari desain ROB U1 (8 Nov 2026)

Papan «ROB U1» (`/mnt/project-files/servana-design/fase-berikutnya/README.md`) dibaca dan rencana diselaraskan. Perbedaan dari versi rencana sebelumnya:

| Topik | Rencana sebelumnya | Sekarang (mengikuti desain) |
| --- | --- | --- |
| Kapan ada draf tersimpan | Setiap tinjau membuat baris draf | Tinjau tidak menyimpan apa pun (`previewBulk`). Baris draf hanya untuk saran AI. «Terapkan» menulis batch langsung `applied`. |
| Draf AI vs Simpan biasa | Satu jalur draf untuk semua sumber | Dua jalur: Simpan biasa (browser ke `previewBulk` lalu `applyBulk`) dan saran AI berlabel «saran AI», kedaluwarsa 7 hari, diterapkan lewat `applyBulk` oleh manusia. |
| Isi saran AI | Nama, kategori, urutan; tanpa harga | Ketersediaan dan kategori; tanpa menghapus; ditolak bila memuat harga, nama atau urutan. Desain menyebut «harga/ketersediaan/kategori»; PM memutuskan harga tidak ikut (ADR onboarding). |
| Item tidak ditemukan | Galat yang harus ditandai lewati | Status «dilewati», tidak pernah dibuat baru, tidak menghalangi. |
| Baris galat | Terapkan ditolak sampai ditandai lewati eksplisit (Keputusan PM 4) | Baris «salah» tidak pernah ikut dan tidak menghalangi; jumlahnya tampil di tinjau. Keputusan PM 4 diganti. «Perlu dicek» ikut hanya setelah dikonfirmasi per baris. |
| Konflik | Satu baris konflik menolak seluruh terapkan | Per baris dengan savepoint: baris konflik tidak ditulis dan melaporkan siapa dan kapan; baris lain tertulis (frame «sebagian gagal»). Hash pratinjau hanya menjaga isi operasi. Ini mengubah keputusan rancangan 4 lama («semua atau tidak sama sekali»). |
| Status baris | `severity` error/warning | `RowStatus`: siap, perlu dicek, salah, dilewati (empat status papan). |
| Bilah massal | Tidak ada | `PriceRule` (naik/turun persen dalam basis poin, tetapkan, pembulatan 100/500/1.000, contoh hasil), «Tandai habis», «Pindah kategori», «Salin ke cabang» sebagai pembuat operasi murni. |
| Hanya baca | Tidak dirinci | `listMenuTable` mengembalikan `editable` per kolom dari izin dan batas cabang; UI menampilkan hanya-baca. Mode Tabel di HP hanya baca adalah urusan UI. |
| Dua mode | Tidak dirinci | Kartu dan Tabel memakai `listMenuTable` dan `applyBulk` yang sama. |

Keputusan PM 1 sampai 3 (kolom merchant, ringkasan Counter, undo sebagian) tidak berubah oleh desain.

### Keputusan PM atas pertanyaan dari desain (8 Nov 2026)

Semua lima pertanyaan dari desain sudah dijawab dan tidak ada yang terbuka.

1. **Saran AI tidak memuat harga** (ADR onboarding). Harga hanya berubah lewat aturan harga yang diketik pemilik di bilah massal (`PriceRule`), dan tetap lewat tinjau. Tidak ada ADR baru. Parser saran AI menolak harga.
2. **«Kode kasir» = SKU dan PLU.** Model data sudah punya `dishes.sku` dan `dishes.plu` (editor item: «Kode kasir & POS»). Keduanya jadi kolom sunting massal dengan izin `menu.write`; kode ganda (sudah dipakai item lain, atau dobel di dalam satu tempel) berstatus «salah». Tingkat merchant, jadi ikut aturan Keputusan PM 1.
3. **Izin per kolom.** Staf yang hanya punya `menu.availability` mengedit kolom ketersediaan dan melihat kolom lain hanya-baca (`editable` per kolom dari `listMenuTable`). Begitu pula pemegang `menu.price` saja: hanya kolom harga.
4. **Terapkan sebagian, dengan konfirmasi.** Baris yang tidak konflik tertulis, baris konflik dilaporkan; layar tinjau meminta konfirmasi sebelum terapkan bila ada baris «salah» atau «dilewati».
5. **Aturan harga pada harga cabang:** baris yang ikut harga dasar dilewati dan dilaporkan (tidak dibuatkan harga cabang baru).

## Definition of Done

- [ ] Sunting massal untuk nama, harga dasar, harga per cabang dan kanal, ketersediaan, aktif, kategori dan urutan, dengan diff dan pratinjau di server sebelum terapkan; pratinjau tidak menulis apa pun (tidak ada yang tersimpan sebelum «Tinjau perubahan»).
- [ ] Setiap kueri berskop `merchant_id` (dan `store_id`); tes membuktikan merchant lain dan cabang di luar batas anggota tidak terbaca dan tidak tertulis.
- [ ] Harga integer rupiah dalam batas; Rp0 dan harga di bawah Rp1.000 tidak lolos tanpa konfirmasi.
- [ ] Saran AI terpisah dari Simpan biasa: tidak bisa diterapkan oleh kode AI, hanya ketersediaan dan kategori, tanpa harga, kedaluwarsa 7 hari.
- [ ] Terapkan dan undo idempoten; dua pemanggilan menulis sekali. Konflik dilaporkan dengan siapa dan kapan, baris lain tetap tertulis.
- [ ] Tempel TSV/CSV memberi status per baris (siap, perlu dicek, salah, dilewati) dengan nomor baris asli; baris salah tidak pernah ikut dan tidak ada pemotongan diam-diam.
- [ ] Ubah harga massal (persen, tetapkan, pembulatan) dihitung dengan bilangan bulat dan menampilkan contoh hasil.
- [ ] Audit per item tetap terbaca di Riwayat item; ada satu baris `menu_bulk_edit` per batch.
- [ ] Telemetri tanpa nama atau harga.
- [ ] Migrasi tabel kosong, maju saja, `db:types` dijalankan; `npm run check` lulus; semua tes di Units ada dan gagal tanpa perubahannya.

## Verification

- `npm run check` pada tiap PR kode.
- Suite database nyata (T6): `TEST_DATABASE_URL=... npx vitest run tests/menu-bulk-*.test.ts tests/menu-service.test.ts tests/store-prices.test.ts tests/menu-history.test.ts`.
- Migrasi: `npm run db:migrate` pada database kosong dan pada salinan seed Nostro; `npm run db:types` tanpa selisih tak terduga.
- Tes penjaga dipastikan pernah gagal (hapus penjagaannya sementara, lihat merah, kembalikan).
- UI: tangkapan layar 390 px dan mode gerak berkurang dikerjakan di PR UI, bukan di sini.

## Rollout

- Urutan: unit 2 (migrasi) dulu; unit 3 sampai 6 tidak butuh langkah manual. Migrasi jalan saat start (ADR-031). Tidak ada env var, tidak ada perubahan Coolify, tidak ada perubahan database produksi manual. Tabel kosong tidak mengubah apa yang dilihat tamu.
- Tanpa UI, tidak ada yang bisa memanggil fungsi ini dari browser; aksi dipasang bersama UI. Jadi unit 2 sampai 5 aman digabung lebih dulu.
- Rollback: revert PR lewat PR baru. Migrasi tidak diedit; tabel `menu_bulk_batches` yang tidak terpakai dibiarkan atau dibuang lewat migrasi maju.
- Nomor migrasi: PR migrasi pertama yang dibuka mengambil nomor kosong berikutnya di `main` dan PR terbuka; tidak ada nomor yang diklaim di rencana ini.

## Risiko

- **Penulisan harga massal.** Salah pemetaan kolom bisa mengubah banyak harga sekaligus. Penjaga: pratinjau diff wajib dengan hash, konfirmasi harga di bawah Rp1.000, Rp0 butuh konfirmasi, undo, batas baris.
- **Kebuntuan dan transaksi panjang.** Kunci berurutan menurut id; batas 500 baris; diukur di unit 4.
- **Pemberitahuan cetak Counter** (Keputusan PM 2): ringkasan butuh jenis dokumen cetak baru; bergantung pada Counter Android (lihat Keputusan PM 2).
- **Perubahan berebut dengan editor satu item atau Stok.** Dicek lewat `expected` dan `FOR UPDATE`; hasilnya galat `stale`, bukan menimpa.
- **Fokus tertarik ke enterprise** (risiko di kartu): rencana ini tetap kecil dan berguna untuk merchant 1 sampai 5 outlet; tidak ada fitur hanya-jaringan-besar di lapisan data.
- **Draf menumpuk.** Batas 20 draf terbuka dan umur 7 hari.

## Plan review

Satu putaran sesuai `/team-plan`.

- **Coherence.** Unit 2 sampai 6 menutup semua butir Definition of Done: kolom dan batas (2), tempel dan tabel (3), diff, terapkan, idempotensi dan izin (4), undo, riwayat dan penjaga AI (5), aksi dan telemetri (6). Diubah: penjaga AI dipindah dari unit 4 ke unit 5 supaya satu PR memuat fungsi terap dan tes yang memindainya tidak terpisah dari fungsi undo. Pembaruan 8 Nov: unit 3 sampai 6 menyesuaikan dengan pratinjau tanpa simpan, saran AI terpisah, terapkan per baris dan pembuat operasi bilah massal.
- **Feasibility.** `updateDish` membuka transaksinya sendiri (`service.ts:610`), jadi tidak bisa dipanggil dalam transaksi batch; unit 4 memecahnya jadi `updateDishIn` dan `updateDish` memanggilnya. Itu satu-satunya perubahan pada kode yang ada; `menu-service.test.ts` menjaganya. `parseCsvPrice` dan `parseCsvRows` sudah diekspor; `detectDelimiter` belum (diekspor di unit 3). Temuan baru: `detectDelimiter` tidak mengutamakan tab, jadi tempel satu kolom bisa salah dibaca; dimasukkan ke unit 3 dengan tesnya.
- **Rules.** Tidak ada migrasi yang diubah (D2). `merchant_id` selalu dari `Actor` (D1). Rupiah integer (D3). Idempotensi pada buat, terapkan, undo (D5). `src/server/db` dan `db/migrations` adalah jalur berisiko, jadi owner perlu menyetujui PR migrasi; T3 dipenuhi oleh tes jalur gagal di unit 2, 4 dan 5. `src/server/ai` hanya dijaga, tidak diubah. Temuan: izin harus dicek dua kali (saat buat dan saat terapkan) karena penerap bisa orang lain; ditambahkan.
- **Risk.** Satu temuan keras: premis "mode tabel dasar sudah ada" salah; kartu ORD2-09 dikoreksi. Dua risiko produk (pemberitahuan cetak, staf terbatas cabang) sudah diputuskan PM pada 8 Nov 2026 dan masuk Keputusan PM.
