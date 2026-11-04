# Kasus Uji: Issue #416 — Studio Cabang & Salin: kumpulan teks dan tampilan kecil (QA putaran 2, STU-3)

Ditulis SEBELUM kode perbaikan (sesuai urutan wajib: desain → kasus uji → kode → verifikasi QA → rilis).

---

## TC-416-1: Pratinjau Salin ke cabang — teks "menjadi harga dasar" dengan "(dihapus dari toko ini)"

**Kriteria:** Baris harga khusus yang dibuang saat pilih "Timpa" ditulis sebagai "(harga khusus cabang ini dihapus)", BUKAN "menjadi harga dasar RpXX, tersedia (dihapus dari toko ini)".

**Lokasi kode:** `src/server/stores/duplicate.ts` → group `prices` → fungsi `kept` / `rows`

**Langkah uji:**
1. Buka halaman Salin ke cabang (`/admin/m/{slug}/stores/salin?dari={sourceStoreId}`)
2. Pilih cabang sumber yang punya harga khusus (override) untuk beberapa item
3. Pilih cabang tujuan yang juga punya harga khusus berbeda untuk item yang sama
4. Centang grup "Harga dan item yang dijual"
5. Pilih mode "Timpa" (keepTargetPrices = false)
6. Amati pratinjau baris yang akan dihapus dari cabang tujuan

**Hasil diharapkan:**
- Baris yang dihapus ditulis: `{nama item} (harga khusus cabang ini dihapus)`
- TIDAK ada frasa "menjadi harga dasar Rp..., tersedia (dihapus dari toko ini)"

**Status:** BELUM DITULIS (menunggu implementasi)

---

## TC-416-2: Riwayat penyalinan — jam konsisten (WIB) tidak mengikuti zona cabang sumber

**Kriteria:** Semua jam di riwayat penyalinan ditulis dalam WIB (UTC+7), tidak berubah saat ganti cabang sumber.

**Lokasi kode:** `src/app/admin/(app)/m/[merchant]/stores/salin/page.tsx` → fungsi `when` / format waktu

**Langkah uji:**
1. Buka halaman Salin ke cabang
2. Pilih cabang sumber A (WIB), catat jam entri riwayat (mis. "19 Okt, 15.26")
3. Ganti cabang sumber ke B (WITA), amati entri riwayat yang SAMA

**Hasil diharapkan:**
- Jam entri riwayat TETAP "19 Okt, 15.26" (WIB)
- TIDAK berubah menjadi "16.26" atau zona lain

**Status:** BELUM DITULIS (menunggu implementasi)

---

## TC-416-3: Daftar cabang — ringkasan "Cara pesan" mengikuti apa yang tamu bisa pesan (bukan channel aktif)

**Kriteria:** Cabang dengan `dine_in` aktif tapi `guestOrdering = false` ("Hanya di kasir") menampilkan "QR di kasir" BUKAN "Scan QR meja". Jika `takeaway` aktif tapi `guestOrdering = false`, menampilkan "Hanya di kasir" untuk bawa pulang.

**Lokasi kode:** `src/app/admin/(app)/m/[merchant]/stores/page.tsx` → fungsi `ways(store)`

**Langkah uji:**
1. Buat cabang dengan: `dine_in: true`, `guestOrdering: false` (Hanya di kasir), `takeaway: false`
2. Buka daftar cabang (`/admin/m/{slug}/stores`)
3. Amati kolom "Cara pesan" untuk cabang tersebut

**Hasil diharapkan:**
- Tampil: "QR di kasir" (karena tamu tidak bisa scan QR meja, hanya kasir yang catat)
- TIDAK tampil: "Scan QR meja"

**Status:** BELUM DITULIS (menunggu implementasi)

---

## TC-416-4: Cabang baru — petunjuk "Jumlah meja" sesuai aturan 0–100 (R-STU-3-01)

**Kriteria:** Label/input "Jumlah meja" menerima 0 (berarti belum ada meja), galat validasi menulis "Jumlah meja 0 sampai 100", petunjuk menuliskan "Isi 0 sampai 100; 0 berarti belum ada meja."

**Lokasi kode:** 
- `src/components/admin/NewBranchFields.tsx` → baris 146-160
- `src/lib/stores/branch.ts` → `TABLES_ON_CREATE_MAX = 100`
- `src/server/stores/create-branch.ts` → validasi baris 41-42

**Langkah uji:**
1. Buka halaman Cabang baru (`/admin/m/{slug}/stores/baru`)
2. Aktifkan "Scan QR di meja"
3. Kosongkan field "Jumlah meja" / isi 0
3. Klik "Buat cabang"
4. Coba isi 101 → lihat galat

**Hasil diharapkan:**
- 0 diterima (cabang dibuat tanpa meja)
- Galat untuk >100: "Jumlah meja 0 sampai 100."
- Petunjuk: "Isi 0 sampai 100; 0 berarti belum ada meja. Meja bisa ditambah nanti di tab Meja & QR."

**Status:** BELUM DITULIS (menunggu implementasi)

---

## TC-416-5: Pemilih cabang — menampilkan kode cabang saat nama sama (di Undang staf, Akses staf, Toko per brand, Editor item)

**Kriteria:** Dua cabang bernama "Grup QA Dua Kemang" (kode KEMANG, KEMANG-2) ditampilkan sebagai "Kemang (KEMANG)" dan "Kemang (KEMANG-2)" di semua pemilih cabang.

**Lokasi kode:**
- `src/lib/stores/names.ts` → `distinctStoreNames()` (SUDAH BENAR)
- `src/components/admin/StoreAccessField.tsx` → pemakai `distinctStoreNames`
- `src/app/admin/(app)/m/[merchant]/staff/page.tsx` → pemakai `distinctStoreNames`
- `src/app/admin/(app)/m/[merchant]/brand/page.tsx` → pemilih "Toko per brand"
- `src/components/admin/StorePriceFields.tsx` / `RecipeEditor.tsx` / `DishCounterFields.tsx` → "Harga di ..."

**Langkah uji:**
1. Buat 2 cabang nama sama "Test Cabang" (kode TEST, TEST-2)
2. Buka: Undang staf → pilih cabang, Akses staf existing → cabang, Toko per brand, Menu → item → Harga di cabang
3. Amati label tiap cabang

**Hasil diharapkan:**
- Semua pemilih menampilkan "Test Cabang (TEST)" dan "Test Cabang (TEST-2)"
- Bisa dibedakan tanpa klik/buka detail

**Status:** BELUM DITULIS (menunggu implementasi — `distinctStoreNames` sudah ada, perlu dipakai di 4 lokasi)

---

## TC-416-6: Halaman cabang lain untuk manajer cabang tertentu — pesan akses jelas

**Kriteria:** Manajer cabang tertentu (hanya kelola cabang A) buka `/stores/{id cabang B}` → menampilkan "Akun Anda hanya mengelola cabang tertentu. Cabang ini tidak termasuk." BUKAN "Halaman tidak ditemukan ... Kalau Anda datang dari QR..."

**Lokasi kode:** `src/server/stores/access.ts` → error message, `src/app/admin/(app)/m/[merchant]/stores/[storeId]/page.tsx`

**Langkah uji:**
1. Buat akun staf dengan akses hanya cabang A
2. Login sebagai staf tersebut
3. Buka URL cabang B langsung: `/admin/m/{slug}/stores/{storeId-B}`

**Hasil diharapkan:**
- Pesan: "Akun Anda hanya mengelola cabang tertentu. Cabang ini tidak termasuk."
- Status 403/404 tapi pesan jelas untuk STAF (bukan untuk tamu QR)

**Status:** BELUM DITULIS (menunggu implementasi)

---

## TC-416-7: Pasang Counter — teks rujukan Studio mengarah ke "Cabang › (cabang) › Kasir"

**Kriteria:** Layar Counter (tablet kasir) menulis: "Masukkan kode pasang dari Servana Studio › Cabang › (nama cabang) › Perangkat & printer"

**Lokasi kode:** 
- `src/components/counter/Gates.tsx` → baris 62 (lead text PairScreen)
- `src/app/admin/(app)/m/[merchant]/stores/[storeId]/devices/page.tsx` → baris 194 (instruksi)

**Langkah uji:**
1. Buka halaman Perangkat & printer di Studio (`/admin/m/{slug}/stores/{storeId}/devices`)
2. Tambah perangkat → dapatkan kode pasang
3. Buka Counter di tablet/browser terpisah (`/counter`)
3. Amati teks lead di layar "Hubungkan perangkat ini"

**Hasil diharapkan:**
- Counter: "Masukkan kode pasang dari Servana Studio › Cabang › (nama cabang) › Perangkat & printer"
- Studio (devices/page): "Masukkan kode pasang ini:" (sudah benar)

**Status:** BELUM DITULIS (menunggu implementasi — hanya Counter yang salah)

---

## TC-416-8: Target sentuh 48 px — tombol di halaman cabang minimal 48 px tinggi

**Kriteria:** Semua tombol/aksi di halaman cabang (`/admin/m/{slug}/stores/{storeId}`) tinggi minimal 48 px:
- "Jeda sekarang" (tab Info)
- "Buka hari ini" (tab Jam buka, saat hari tutup)
- "Tambah" (meja/printer/dll)
- "Cetak QR …"
- "Lainnya" (more menu)
- "Tambah perangkat/printer"

**Lokasi kode:** `src/app/admin/cabang.css` → class `.studio-form-actions button`, `.studio-day-actions button`, `.cabang-more-menu button`, `.studio-add-sheet summary`, dsb.

**Langkah uji:**
1. Buka halaman cabang di viewport 390 px (mobile)
2. Inspeksi tinggi tiap tombol di atas (DevTools → Computed → height)
3. Atau gunakan Playwright: `await expect(button).toHaveCSS('min-height', '48px')`

**Hasil diharapkan:**
- Semua tombol di atas: `min-height: 48px` (atau `height >= 48px`)
- Saat ini ditemukan 38 px pada beberapa

**Status:** BELUM DITULIS (menunggu implementasi — CSS fix)

---

## TC-416-9: Jam buka — pratinjau "Toko sedang tutup" HANYA saat benar-benar tutup, bukan setelah "Hapus semua jam"

**Kriteria:** Tanpa jam buka (semua dihapus), cabang dianggap SELALU BUKA. Pratinjau status di header halaman cabang menampilkan "Menerima pesanan" (hijau), BUKAN "Toko sedang tutup" (kuning).

**Lokasi kode:** 
- `src/app/admin/(app)/m/[merchant]/stores/[storeId]/page.tsx` → perhitungan `state` via `openState()`
- `src/server/stores/hours.ts` → `openState()` logika: tanpa jam = selalu buka
- `src/components/admin/HoursEditor.tsx` → tombol "Hapus semua jam" mengirim ranges = []

**Langkah uji:**
1. Buka halaman cabang → tab "Jam buka"
2. Klik "Hapus semua jam" → Simpan
3. Amati header halaman cabang (status chip di sebelah nama cabang)

**Hasil diharapkan:**
- Chip: "Menerima pesanan" (hijau, dot live)
- TIDAK: "Toko sedang tutup" / "Di luar jam buka"

**Status:** BELUM DITULIS (menunggu implementasi)

---

## Ringkasan File yang Terlibat (untuk Engineer)

| File | Peran |
|------|-------|
| `src/server/stores/duplicate.ts` | TC-416-1 (prices group `kept`/`rows`) |
| `src/app/admin/(app)/m/[merchant]/stores/salin/page.tsx` | TC-416-2 (format waktu WIB fix) |
| `src/app/admin/(app)/m/[merchant]/stores/page.tsx` | TC-416-3 (`ways()` function) |
| `src/components/admin/NewBranchFields.tsx` | TC-416-4 (label/input/galat 0-100) |
| `src/lib/stores/branch.ts` | TC-416-4 (`TABLES_ON_CREATE_MAX`) |
| `src/server/stores/create-branch.ts` | TC-416-4 (validasi server) |
| `src/lib/stores/names.ts` | TC-416-5 (`distinctStoreNames` — sudah benar) |
| `src/components/admin/StoreAccessField.tsx` | TC-416-5 (pakai `distinctStoreNames`) |
| `src/app/admin/(app)/m/[merchant]/staff/page.tsx` | TC-416-5 (pakai `distinctStoreNames`) |
| `src/app/admin/(app)/m/[merchant]/brand/page.tsx` | TC-416-5 (pakai `distinctStoreNames`) |
| `src/components/admin/StorePriceFields.tsx` | TC-416-5 (pakai `distinctStoreNames`) |
| `src/server/stores/access.ts` | TC-416-6 (pesan error akses) |
| `src/app/admin/(app)/m/[merchant]/stores/[storeId]/page.tsx` | TC-416-6, TC-416-9 (render status) |
| `src/components/counter/Gates.tsx` | TC-416-7 (lead text PairScreen) |
| `src/app/admin/(app)/m/[merchant]/stores/[storeId]/devices/page.tsx` | TC-416-7 (instruksi — sudah benar) |
| `src/app/admin/cabang.css` | TC-416-8 (min-height 48px untuk tombol) |
| `src/server/stores/hours.ts` | TC-416-9 (`openState` logika) |
| `src/components/admin/HoursEditor.tsx` | TC-416-9 ("Hapus semua jam" action) |

---

## Catatan Pelaksanaan

- **Semua kasus uji ini HARUS masuk dalam PR perbaikan yang sama** (bukan PR terpisah yang merah).
- PR kasus uji dibuka sebagai **DRAFT** (`gh pr create --draft`).
- Tes gagal dibuktikan di `main` sebelum perbaikan (kutip keluarannya di badan PR).
- Engineer mulai kerja SETELAH kasus uji ditulis dan PR draft dibuat.
- Semua waktu laporan dalam **WIB (UTC+7)**.
