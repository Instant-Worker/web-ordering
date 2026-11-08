/**
 * On-screen help for bulk menu edit (ORD2-09, board «ROB PANDUAN U1»). One place for the words, so the table, the
 * cards on a phone and the review screen say the same thing, and the manual page matches. Plain Indonesian, a next
 * step in every message. Status is always a word as well as a colour.
 */

export const BULK_STATUS_LABEL = {
  ready: "Siap",
  check: "Perlu dicek",
  error: "Salah",
  skipped: "Dilewati",
} as const;

/** The legend under the table: what each status means and what happens to the row on Terapkan. */
export const BULK_STATUS_LEGEND: Record<keyof typeof BULK_STATUS_LABEL, string> = {
  ready: "Siap: tidak ada masalah. Ikut disimpan.",
  check: "Perlu dicek: ada yang perlu Anda pastikan, mis. harga Rp0 atau harga kecil sekali. Ikut disimpan setelah Anda mengonfirmasi.",
  error: "Salah: ada nilai yang tidak bisa dibaca atau tidak boleh. Tidak disimpan. Perbaiki lalu tinjau lagi.",
  skipped: "Dilewati: item tidak ditemukan atau tidak ada yang berubah. Tidak disimpan dan tidak membuat item baru.",
};

/** Tooltips behind the «?» of a column (also read out for touch). */
export const BULK_COLUMN_HELP = {
  name: "Nama item di menu. Mengubahnya berlaku di semua cabang.",
  nameEn: "Nama untuk tamu yang memilih English. Kosongkan sel untuk membiarkannya; tulis - untuk menghapusnya.",
  basePrice: "Harga dasar berlaku di semua cabang. Cabang yang punya harga sendiri tidak ikut berubah.",
  storePrice: "Harga khusus satu cabang dan satu cara pesan. Tulis - supaya ikut harga dasar lagi.",
  isActive: "Ya berarti item tampil di menu. Tidak berarti disembunyikan dari semua cabang.",
  isAvailable: "Habis atau tersedia di satu cabang dan satu cara pesan. Dipakai kasir; item tetap tampil di menu.",
  categoryIds: "Kategori item. Pisahkan dengan | bila lebih dari satu. Kategori baru dibuat dulu di halaman menu.",
  position: "Urutan item di dalam kategorinya, mulai dari 1.",
  sku: "Kode kasir (SKU). Huruf, angka, titik, strip, dan garis bawah. Tidak boleh sama dengan item lain. Tulis - untuk menghapus.",
  plu: "Kode kasir (PLU). Aturannya sama dengan SKU.",
} as const;

export const BULK_RULES_HELP = [
  "Tidak ada yang tersimpan sebelum Anda menekan Tinjau perubahan.",
  "Sel yang berubah diberi bingkai kuning dan teks «tadinya».",
  "Baris yang salah tidak pernah ikut disimpan, dan tidak menghalangi baris lain.",
  "Item yang tidak ditemukan dilewati. Untuk menambah item baru, pakai Impor menu.",
  "Setelah disimpan, Batalkan membalik hanya yang belum diubah lagi oleh orang lain.",
] as const;

/** The three example messages of the guide: what it says, why, and the next step. */
export const BULK_ERROR_EXAMPLES: readonly { message: string; why: string; next: string }[] = [
  {
    message: "Harga “25” tidak terbaca atau kecil sekali.",
    why: "Angka di bawah 1.000 bisa berarti Rp25 atau Rp25.000.",
    next: "Tulis Rp 25.000 atau 25000. Bila memang Rp25, konfirmasi di baris itu.",
  },
  {
    message: "Ada 2 item bernama “Nasi Goreng”. Pakai kolom id supaya tidak salah item.",
    why: "Dua item punya nama sama, jadi nama saja tidak cukup untuk mencocokkan baris.",
    next: "Salin tabel dari Studio dengan kolom id, ubah nilainya, lalu tempel lagi.",
  },
  {
    message: "Item ini berubah sejak Anda meninjau.",
    why: "Orang lain menyimpan item itu setelah Anda membuka layar tinjau. Studio menyebut siapa dan kapan.",
    next: "Tinjau lagi. Baris lain sudah tersimpan dan tidak perlu diulang.",
  },
];

export const BULK_OFFLINE_NOTICE = "Tidak ada koneksi, perubahan Anda tetap di layar.";
