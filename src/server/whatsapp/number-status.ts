/*
 * The seven statuses of a merchant's own WhatsApp number (ADR-090 part e1, R-WA-13 to R-WA-16), the moves
 * between them, and the words Studio shows for each. Pure data: the page, the picker and the tests read
 * the same table. The sentences and next steps are the ones of the Figcraft board "Tujuh status nomor
 * WhatsApp" (ORD2-08).
 */

export const NUMBER_STATUSES = ["not_requested", "requested", "session_created", "awaiting_scan", "active", "disconnected", "blocked"] as const;
export type NumberStatus = (typeof NUMBER_STATUSES)[number];
export type NumberMode = "shared" | "own";

/** Every move the machine allows, by the status it starts from. Anything else is refused. */
export const NUMBER_MOVES: Record<NumberStatus, readonly NumberStatus[]> = {
  not_requested: ["requested"],
  // Cancelling a request goes back to "not requested".
  requested: ["session_created", "not_requested"],
  session_created: ["awaiting_scan", "not_requested"],
  // A scan that never comes can be restarted from the session; a dropped session is "disconnected".
  awaiting_scan: ["active", "session_created", "disconnected", "blocked", "not_requested"],
  active: ["disconnected", "blocked"],
  // Scanning again returns to "awaiting scan"; a session that comes back by itself is active at once.
  disconnected: ["awaiting_scan", "active", "blocked", "not_requested"],
  // Only Servana lifts a block; the merchant can give the number up.
  blocked: ["not_requested"],
};

export function canMove(from: NumberStatus, to: NumberStatus): boolean {
  return NUMBER_MOVES[from].includes(to);
}

/** The statuses a move to `to` may start from. */
export function movesInto(to: NumberStatus): NumberStatus[] {
  return NUMBER_STATUSES.filter((from) => canMove(from, to));
}

export type StatusTone = "none" | "wait" | "ok" | "bad";

export interface StatusText {
  label: string;
  tone: StatusTone;
  sentence: string;
  next: string;
}

export const STATUS_TEXT: Record<NumberStatus, StatusText> = {
  not_requested: {
    label: "Belum diminta",
    tone: "none",
    sentence: "Toko Anda memakai nomor Servana bersama.",
    next: "Mau nomor sendiri? Isi nomor, lalu tekan Minta nomor ini.",
  },
  requested: {
    label: "Diminta",
    tone: "wait",
    sentence: "Permintaan nomor sudah masuk. Tim Servana menyiapkan sambungannya.",
    next: "Tunggu kabar dari tim Servana. Tidak ada yang perlu Anda lakukan.",
  },
  session_created: {
    label: "Sesi dibuat",
    tone: "wait",
    sentence: "Sambungan sudah disiapkan, tinggal dihubungkan ke HP Anda.",
    next: "Siapkan HP pemilik nomor, buka WhatsApp.",
  },
  awaiting_scan: {
    label: "Menunggu pindai",
    tone: "wait",
    sentence: "Menunggu kode QR dipindai.",
    next: "Di HP: Pengaturan, Perangkat tertaut, Tautkan perangkat, lalu pindai kode.",
  },
  active: {
    label: "Aktif",
    tone: "ok",
    sentence: "Tamu menerima pesan dari nomor toko Anda.",
    next: "Tidak ada.",
  },
  disconnected: {
    label: "Terputus",
    tone: "bad",
    sentence: "Pesan sementara dikirim lewat nomor Servana sampai nomor Anda terhubung lagi.",
    next: "Pindai kode QR lagi.",
  },
  blocked: {
    label: "Diblokir",
    tone: "bad",
    sentence: "Pesan sementara dikirim lewat nomor Servana. Pakai nomor lain atau hubungi tim Servana.",
    next: "Hubungi Servana. Jangan pindai ulang berkali-kali.",
  },
};

/** The label under the number when the merchant's own number is down and Servana's carries the messages (R-WA-14, D13). */
export const FELL_BACK_LABEL = "Sementara dikirim lewat nomor Servana";

/** The heading of the blocked notice (PM ordering, 5 Nov: a blocked number falls to Servana's like a disconnected one). */
export const BLOCKED_TITLE = "Nomor diblokir WhatsApp";

export function isNumberStatus(value: unknown): value is NumberStatus {
  return typeof value === "string" && (NUMBER_STATUSES as readonly string[]).includes(value);
}
