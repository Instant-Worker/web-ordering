/*
 * The text of every answer to a guest keyword (ADR-091). Pure functions, no database: each string is the
 * one in the design file `servana-design/pesan/teks-balasan-wa.md`, and tests/wa-keyword-replies.test.ts
 * compares them with a copy of it. Nothing here is written in the voice of an offer: an answer to a
 * keyword is an account message (CRM spec, "Teks balasan").
 *
 * `redeem` says whether TUKAR works yet. It is false until part d of #745 lands; with it false the texts
 * do not name TUKAR, LANJUT or YA, words that get no answer yet (the design names TUKAR in three of them).
 * TEMPORARY: the texts without TUKAR are derived by us and approved by PM CRM (3 Nov); part d flips
 * `REPLY_OPTIONS.redeem` and the design's own texts apply.
 */

export type ReplyMode = "points" | "stamps";

export interface ReplyOptions {
  redeem: boolean;
}

/** Whole rupiah as the design writes it: "Rp24.000" (no space). Integer only, as everywhere. */
export function rupiah(amount: number): string {
  if (!Number.isInteger(amount)) throw new Error("IDR amounts must be integer rupiah");
  return `Rp${amount.toLocaleString("id-ID")}`;
}

const ZONE = "Asia/Jakarta";
/** "15 Nov": day and short month in the branch's zone. */
export function shortDate(date: Date): string {
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: ZONE }).format(date).replace(".", "");
}

/** "A, B dan C" for names, as the design writes two ("A dan B"). */
const joinNames = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} dan ${names[names.length - 1]}` : (names[0] ?? "kami"));

const hello = (firstName: string | null) => (firstName ? `Halo Kak ${firstName}.` : "Halo Kak.");

/** "A, B, dan C" as the design writes the list of words / "A dan B" / "A". */
const joinWords = (words: readonly string[]) => (words.length > 2 ? `${words.slice(0, -1).join(", ")}, dan ${words[words.length - 1]}` : words.join(" dan "));

export interface PointsView {
  firstName: string | null;
  branch: string;
  mode: ReplyMode;
  /** Points, or live stamps on the card in stamp mode. */
  points: number;
  /** Rupiah the points are worth (points mode). */
  pointsValue: number;
  vouchers: number;
  /** Stamp mode: the card, the reward it ends in, and stamps that expire inside 30 days. */
  card: { filled: number; perCard: number; rewardName: string | null; expiring: { stamps: number; on: Date } | null } | null;
}

export function pointsReply(v: PointsView, o: ReplyOptions): string {
  if (v.mode === "stamps" && v.card) {
    const left = v.card.perCard - v.card.filled;
    const toGo = left > 0 && v.card.rewardName ? `, ${left} lagi dapat ${v.card.rewardName}` : "";
    const expiring = v.card.expiring ? ` ${v.card.expiring.stamps} stempel hangus ${shortDate(v.card.expiring.on)}.` : "";
    return `${hello(v.firstName)} Di *${v.branch}* stempel Kakak *${v.card.filled} dari ${v.card.perCard}*${toGo}. Voucher aktif: ${v.vouchers}.${expiring}`;
  }
  const next = o.redeem ? " Balas TUKAR untuk lihat hadiah." : "";
  return `${hello(v.firstName)} Di *${v.branch}* poin Kakak *${v.points}* (senilai ${rupiah(v.pointsValue)}). Voucher aktif: ${v.vouchers}.${next}`;
}

export interface VoucherLine {
  /** "Diskon Rp10.000", "Diskon 10%" or the item's own name. */
  label: string;
  until: Date;
}

/** At most this many voucher lines in one message (D18). Not the same limit as MAX_MERCHANTS in handlers/guest.ts, which caps a list of choices at one digit. */
export const MAX_LIST_LINES = 5;

/** No code is shown: the cashier finds the voucher by the guest's number (D18). The five shown expire first (design, f2-wa-4-voucher). */
export function vouchersReply(branch: string, vouchers: readonly VoucherLine[]): string {
  if (vouchers.length === 0) return `Belum ada voucher aktif di ${branch}.`;
  if (vouchers.length === 1) return `Voucher aktif di ${branch}: 1. ${vouchers[0].label}, berlaku sampai ${shortDate(vouchers[0].until)}. Tunjukkan nomor HP Kakak di kasir.`;
  const shown = [...vouchers].sort((a, b) => a.until.getTime() - b.until.getTime()).slice(0, MAX_LIST_LINES);
  const more = vouchers.length - shown.length;
  const lines = shown.map((v, i) => `${i + 1}. ${v.label}, berlaku sampai ${shortDate(v.until)}`);
  if (more > 0) lines.push(`Dan ${more} voucher lain, lihat di Poin saya.`);
  return [`Voucher aktif di ${branch}:`, ...lines, "Tunjukkan nomor HP Kakak di kasir."].join("\n");
}

export function helpReply(mode: ReplyMode, o: ReplyOptions): string {
  const lines = ["Kakak bisa kirim:"];
  if (mode === "stamps") lines.push("STEMPEL: cek kartu stempel");
  else lines.push("POIN: cek poin dan voucher");
  lines.push("VOUCHER: lihat voucher aktif");
  if (o.redeem && mode === "points") lines.push("TUKAR: tukar poin dengan hadiah");
  lines.push("BANTUAN: daftar ini", "BERHENTI: berhenti terima promo");
  return lines.join("\n");
}

/** Said once a day to a message that is no keyword. */
export function unknownWordReply(mode: ReplyMode, o: ReplyOptions): string {
  const words = [mode === "stamps" ? "STEMPEL" : "POIN", "VOUCHER", ...(o.redeem && mode === "points" ? ["TUKAR"] : []), "BANTUAN"];
  return `Maaf, kami hanya mengerti ${joinWords(words)}.`;
}

export const UNREGISTERED_REPLY = "Nomor ini belum terdaftar di toko mana pun yang kami layani.";
export const LIST_EXPIRED_REPLY = "Pilihan tadi sudah tidak berlaku. Balas POIN untuk mulai lagi.";
export const noListReply = (o: ReplyOptions) => `Tidak ada daftar yang sedang dibuka. Kirim POIN${o.redeem ? " atau TUKAR" : ""} untuk mulai.`;
/** The one answer to STOP SEMUA on the shared number, naming each cabang (design, f2-wa-4-voucher). */
export const stopAllReply = (branches: readonly string[]) =>
  `Baik, Kakak tidak akan menerima pesan WhatsApp dari Servana untuk akun di ${joinNames(branches)} lagi (struk, poin, promo), kecuali kode verifikasi yang Kakak minta.`;

/** BERHENTI from a number that maps to no merchant it was written to (D14, D8). */
export const STOP_UNRECOGNISED_REPLY = "Kami belum bisa mengenali nomor ini. Hubungi toko langsung.";

/** The numbered list of merchants a number is registered at. */
export function pickMerchantReply(firstName: string | null, names: readonly string[]): string {
  return [`${hello(firstName)} Nomor ini terdaftar di ${names.length} tempat. Balas angka 1-${names.length} untuk pilih:`, ...names.map((n, i) => `${i + 1}. ${n}`)].join("\n");
}

// ---- TUKAR and LANJUT (part d1). The texts are the design's, f2-wa-2-tukar.

export interface RewardLine {
  name: string;
  cost: number;
}

/** "10.58": the hour as the design writes it, in the branch's zone. */
export function clockTime(date: Date): string {
  return new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: ZONE }).format(date);
}

export const stampRedeemReply = (branch: string) => `Di ${branch} hadiah diambil lewat kartu stempel penuh. Tunjukkan nomor HP Kakak di kasir.`;

export function rewardListReply(branch: string, points: number, rewards: readonly RewardLine[]): string {
  return [`Hadiah yang bisa Kakak tukar di *${branch}* (poin Kakak *${points}*):`, ...rewards.map((r, i) => `${i + 1}. ${r.name}, ${r.cost} poin`), "Balas angka untuk memilih."].join("\n");
}

export const tooFewPointsReply = (cheapest: RewardLine, points: number) => `Belum ada hadiah yang cukup dengan poin Kakak. ${cheapest.name} butuh ${cheapest.cost} poin, poin Kakak ${points}.`;
export const pointsChangedReply = (points: number, cost: number) => `Poin Kakak ${points}, hadiah ini butuh ${cost}.`;
/** TEMPORARY: the design has no text for a branch with no reward at all; asked of PM CRM and design in the PR. */
export const noRewardsReply = (branch: string) => `Belum ada hadiah yang bisa ditukar di ${branch}.`;

export const confirmRedeemReply = (reward: RewardLine) => `Tukar *${reward.name}* dengan ${reward.cost} poin? Balas *LANJUT* dalam 10 menit untuk membuat kodenya. Poin baru dikurangi saat kode dipakai di kasir.`;

export function codeReply(v: { code: string; reward: string; branch: string; until: Date; points: number; cost: number }): string {
  return `Kode tukar Kakak: *${v.code}*. ${v.reward} di ${v.branch}. Berlaku 15 menit, sampai ${clockTime(v.until)}. Tunjukkan kode ini di kasir. Poin Kakak ${v.points}, berkurang ${v.cost} saat kode dipakai.`;
}

export const liveCodeWarningReply = (code: string, until: Date, now: Date) =>
  `Kakak masih punya kode tukar *${code}*, berlaku sampai ${clockTime(until)} (sisa ${Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 60_000))} menit). Kode baru membatalkan kode ini. Balas TUKAR sekali lagi untuk lihat hadiah.`;

export const codeStillValidReply = (code: string, until: Date) => `Kode *${code}* masih berlaku sampai ${clockTime(until)}. Tunjukkan di kasir.`;

// ---- YA (part e) ----

/** The one neutral line when a YA could mean two struk (PM CRM, 3 Nov): no promo, asks for the cabang or BANTUAN. */
export const CONSENT_WHICH_REPLY = "Kami menemukan lebih dari satu struk. Sebut nama cabangnya, atau balas BANTUAN.";

/** `firstName` is the guest's first name, or "Kak" when there is none (firstNameOrKak): "Kak Rani", or just "Kak". */
export const consentThanksReply = (firstName: string, branch: string) =>
  `Terima kasih, ${firstName === "Kak" ? "Kak" : `Kak ${firstName}`}. Kakak akan menerima kabar dan promo dari ${branch}. Balas BERHENTI kapan saja untuk berhenti.`;

/** A YA after the 24 hours of its struk: the list of BANTUAN under the design's opening line. */
export const consentExpiredReply = (mode: ReplyMode, o: ReplyOptions) =>
  `Kata YA hanya berlaku sampai 24 jam setelah struk. Ini yang bisa Kakak kirim:\n${helpReply(mode, o).split("\n").slice(1).join("\n")}`;

/** A YA from a number that never received a struk asking: the design's opening line (PM CRM, 4 Nov), then the BANTUAN list of the merchant's mode. */
export const consentNoStrukReply = (mode: ReplyMode, o: ReplyOptions) =>
  `Kata YA hanya berlaku setelah Kakak menerima struk dari kami. Ini yang bisa Kakak kirim:\n${helpReply(mode, o).split("\n").slice(1).join("\n")}`;
