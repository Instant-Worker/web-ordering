/*
 * One list of printer problems for every driver (ADR-022). The Android shell maps each SDK's own codes
 * (Epson Epos2, Sunmi, Star, iMin, raw ESC/POS status) onto these, and the Counter screen shows them.
 *
 * `retry` says what happens after the problem, when the job did not print:
 *   auto       transient; the app retries by itself with a backoff
 *   after_fix  a person has to fix something (paper, cover, Bluetooth); the app retries once the
 *              printer reports it is ready again, or when the cashier taps "Coba lagi"
 *   manual     the app does not retry; the cashier picks another printer or cancels the job
 * Whether anything printed is decided separately by the outcome (failed vs uncertain), never by the code.
 */

export type PrinterErrorRetry = "auto" | "after_fix" | "manual";

export interface PrinterErrorInfo {
  /** Short title for the alert, in Indonesian. */
  title: string;
  /** What the cashier should do. */
  action: string;
  retry: PrinterErrorRetry;
}

export const PRINTER_ERRORS = {
  printer_offline: {
    title: "Printer tidak tersambung",
    action: "Pastikan printer menyala dan tersambung (kabel, Wi-Fi atau Bluetooth).",
    retry: "auto",
  },
  not_found: {
    title: "Printer tidak ditemukan",
    action: "Periksa alamat printer (IP atau Bluetooth) di Pengaturan › Printer di perangkat ini, lalu nyalakan printer.",
    retry: "auto",
  },
  busy: {
    title: "Printer sedang dipakai",
    action: "Tunggu sebentar; aplikasi akan mencoba lagi.",
    retry: "auto",
  },
  timeout: {
    title: "Printer tidak menjawab",
    action: "Periksa sambungan printer; aplikasi akan mencoba lagi.",
    retry: "auto",
  },
  disconnected: {
    title: "Sambungan printer terputus",
    action: "Periksa kabel, Wi-Fi atau Bluetooth printer.",
    retry: "auto",
  },
  service_disconnected: {
    title: "Layanan printer terputus",
    action: "Aplikasi menyambung ulang ke printer; kalau tidak berhasil, mulai ulang perangkat.",
    retry: "auto",
  },
  bluetooth_off: {
    title: "Bluetooth mati",
    action: "Nyalakan Bluetooth di perangkat ini.",
    retry: "after_fix",
  },
  permission_denied: {
    title: "Izin printer belum diberikan",
    action: "Berikan izin Bluetooth atau USB untuk Servana Counter di pengaturan Android.",
    retry: "after_fix",
  },
  paper_out: {
    title: "Kertas habis",
    action: "Ganti gulungan kertas, tutup printer, lalu cetakan akan dilanjutkan.",
    retry: "after_fix",
  },
  paper_near_end: {
    title: "Kertas hampir habis",
    action: "Siapkan gulungan kertas baru.",
    retry: "auto",
  },
  cover_open: {
    title: "Tutup printer terbuka",
    action: "Tutup penutup kertas printer.",
    retry: "after_fix",
  },
  cutter_error: {
    title: "Pemotong kertas macet",
    action: "Matikan printer, bersihkan kertas yang tersangkut di pemotong, lalu nyalakan lagi.",
    retry: "after_fix",
  },
  overheated: {
    title: "Printer terlalu panas",
    action: "Biarkan printer dingin beberapa menit; cetakan akan dilanjutkan.",
    retry: "after_fix",
  },
  mechanical_error: {
    title: "Printer bermasalah (mekanik)",
    action: "Matikan dan nyalakan printer. Kalau masih gagal, pakai printer lain.",
    retry: "after_fix",
  },
  auto_recover_error: {
    title: "Printer sedang memulihkan diri",
    action: "Tunggu sampai lampu error padam; cetakan akan dilanjutkan.",
    retry: "after_fix",
  },
  unrecoverable_error: {
    title: "Printer rusak",
    action: "Printer perlu diservis. Pilih printer lain untuk mencetak.",
    retry: "manual",
  },
  battery_low: {
    title: "Baterai printer lemah",
    action: "Isi daya printer.",
    retry: "after_fix",
  },
  wait_removal: {
    title: "Ambil kertas di printer",
    action: "Ambil struk yang masih di printer; cetakan berikutnya akan jalan.",
    retry: "after_fix",
  },
  bad_response: {
    title: "Jawaban printer tidak dikenali",
    action: "Matikan dan nyalakan printer, lalu coba lagi.",
    retry: "after_fix",
  },
  memory: {
    title: "Memori perangkat penuh",
    action: "Tutup aplikasi lain lalu coba lagi.",
    retry: "after_fix",
  },
  unconfirmed: {
    title: "Printer tidak mengonfirmasi cetakan",
    action: "Lihat apakah kertasnya keluar. Printer ini tidak bisa memberi tahu; nyalakan \"Anggap tercetak begitu terkirim\" di pengaturan printer kalau selalu begini.",
    retry: "manual",
  },
  unsupported: {
    title: "Printer tidak didukung",
    action: "Model atau jenis sambungan ini belum didukung. Ubah pengaturan printer atau pakai printer lain.",
    retry: "manual",
  },
  invalid_job: {
    title: "Isi cetakan tidak valid",
    action: "Laporkan ke tim Servana; cetakan ini tidak bisa dikirim ke printer.",
    retry: "manual",
  },
  /*
   * The printer's saved address cannot be read. Shells before this code report such an address as
   * `invalid_job` or `printer_offline`; web apps before it show this code as `unknown`.
   */
  invalid_address: {
    title: "Alamat printer salah",
    action: "Perbaiki alamat printer di Pengaturan › Printer di perangkat ini, lalu tekan Coba sekarang.",
    retry: "manual",
  },
  /*
   * No printer on this device serves the job's station (ADR-110: each device chooses its printers). The job
   * is not claimed, so it waits for this device or another one that holds the station.
   */
  no_printer: {
    title: "Belum ada printer untuk station ini",
    action: "Buka Pengaturan › Printer di perangkat ini, lalu pilih printer untuk station tersebut.",
    retry: "manual",
  },
  unknown: {
    title: "Printer gagal mencetak",
    action: "Periksa printer lalu coba lagi.",
    retry: "after_fix",
  },
} as const satisfies Record<string, PrinterErrorInfo>;

export type PrinterErrorCode = keyof typeof PRINTER_ERRORS;

export const PRINTER_ERROR_CODES = Object.keys(PRINTER_ERRORS) as PrinterErrorCode[];

export function isPrinterErrorCode(value: unknown): value is PrinterErrorCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PRINTER_ERRORS, value);
}

export function printerError(code: string): PrinterErrorInfo & { code: PrinterErrorCode } {
  const known = isPrinterErrorCode(code) ? code : "unknown";
  return { code: known, ...PRINTER_ERRORS[known] };
}
