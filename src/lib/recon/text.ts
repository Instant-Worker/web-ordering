import type { ReconReason, ReconStatus } from "./level1";
import type { Level2Reason, Level2Status } from "./level2";

/** Plain words for staff, no accounting terms (R-REK, design of Fase 2). */
export const STATUS_TEXT: Record<ReconStatus, string> = {
  cocok: "Cocok",
  selisih_jumlah: "Selisih",
  perlu_dicek: "Perlu dicek",
  refund_chargeback: "Dikembalikan",
};

export const STATUS_TONE: Record<ReconStatus, "good" | "bad" | "warn" | "accent"> = {
  cocok: "good",
  selisih_jumlah: "bad",
  perlu_dicek: "warn",
  refund_chargeback: "accent",
};

/** One sentence per row; the database keeps only the reason code. `rp` formats whole rupiah. */
export function reasonSentence(row: { reason: ReconReason; amount: number; actual: number | null; diff: number }, rp: (n: number) => string): string {
  switch (row.reason) {
    case "sesuai":
      return "Jumlah di notifikasi Midtrans sama dengan pesanan.";
    case "jumlah_beda":
      return `Pesanan ${rp(row.amount)}, Midtrans mencatat ${rp(row.actual ?? 0)}. Selisih ${rp(Math.abs(row.diff))}.`;
    case "jumlah_tidak_terbaca":
      return "Ada notifikasi Midtrans, tetapi jumlahnya tidak bisa dibaca.";
    case "cek_status":
      return "Dikonfirmasi lewat cek status Midtrans, tanpa notifikasi tersimpan.";
    case "tanpa_bukti":
      return "Pesanan tercatat lunas, tetapi tidak ada notifikasi Midtrans yang tersimpan dan tidak ada bukti cek status.";
    case "refund_berhasil":
      return "Ada pengembalian dana yang berhasil untuk pembayaran ini.";
    case "status_refund_midtrans":
      return "Midtrans mencatat pengembalian dana atau chargeback untuk pembayaran ini.";
  }
}


export const STATUS2_TEXT: Record<Level2Status, string> = {
  cocok: "Sudah dicairkan",
  selisih_jumlah: "Selisih",
  belum_dicairkan: "Belum dicairkan",
  menunggu: "Menunggu",
  refund_chargeback: "Dikembalikan",
};

export const STATUS2_TONE: Record<Level2Status, "good" | "bad" | "warn" | "accent"> = {
  cocok: "good",
  selisih_jumlah: "bad",
  belum_dicairkan: "warn",
  menunggu: "accent",
  refund_chargeback: "accent",
};

/** Level 2 sentence. "Belum dicairkan" means not in the Midtrans report, not "not in the bank account". */
export function reasonSentence2(row: { reason: Level2Reason; amount: number; actual: number | null; diff: number }, rp: (n: number) => string, lateDays: number): string {
  switch (row.reason) {
    case "sesuai":
    case "sudah_dicairkan":
      return "Ada di laporan Midtrans dengan jumlah yang sama dan tanggal pencairan.";
    case "jumlah_beda":
      return `Pesanan ${rp(row.amount)}, laporan Midtrans ${rp(row.actual ?? 0)}. Selisih ${rp(Math.abs(row.diff))}.`;
    case "tercatat_dua_kali":
      return "Pembayaran ini muncul lebih dari satu kali di laporan Midtrans dengan isi yang berbeda.";
    case "bersih_tidak_sama":
      return "Jumlah bersih di laporan tidak sama dengan jumlah kotor dikurangi potongan.";
    case "belum_ada_di_laporan":
      return `Belum ada di laporan Midtrans yang diunggah. Batas pencairan ${lateDays} hari kerja.`;
    case "belum_ada_tanggal_cair":
      return `Ada di laporan Midtrans, tetapi belum ada tanggal pencairan. Batas pencairan ${lateDays} hari kerja.`;
    case "refund_berhasil":
      return "Ada pengembalian dana yang berhasil untuk pembayaran ini.";
  }
}
