import type { ReconReason, ReconStatus } from "./level1";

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

const WIB = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });

/** Who marked a row explained, with date and time in WIB, and the note if there is one. */
export function explainedLine(by: string | null, at: Date, note: string | null): string {
  return `Sudah dijelaskan oleh ${by ?? "staf"} pada ${WIB.format(at)} WIB${note ? `: ${note}` : "."}`;
}
