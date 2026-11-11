import { formatIdr } from "@/lib/ordering/cart";
import type { MonthNumbers } from "@/server/crm/month-summary";
import type { SuppressedReason } from "@/server/crm/suppressed-reasons";
import { quotedWords } from "@/lib/crm/style-text";

export { formatIdr };

const number = new Intl.NumberFormat("id-ID");
export const formatNumber = (value: number) => number.format(value);

export const formatPercent = (value: number, digits = 0) =>
  new Intl.NumberFormat("id-ID", { style: "percent", maximumFractionDigits: digits }).format(value);

const dateFormat =new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" });
const dateTimeFormat = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });

export const formatDate = (date: Date | null | undefined) => (date ? dateFormat.format(date) : "-");
export const formatDateTime = (date: Date | null | undefined) => (date ? dateTimeFormat.format(date) : "-");

/** "hari ini", "kemarin", "5 hari lalu", "3 bulan lalu". */
export function formatAgo(date: Date | null | undefined, now = new Date()): string {
  if (!date) return "belum pernah";
  const days = Math.floor((now.getTime() - date.getTime()) / 86_400_000);
  if (days <= 0) return "hari ini";
  if (days === 1) return "kemarin";
  if (days < 30) return `${days} hari lalu`;
  if (days < 365) return `${Math.floor(days / 30)} bulan lalu`;
  return `${Math.floor(days / 365)} tahun lalu`;
}

/**
 * "Ringkasan orang ini" (#400 unit 9, design crm-3): one sentence of visits, last visit and spend.
 * The store is named only when the caller knows where the last visit was.
 */
export function customerSummary(
  facts: { orderCount: number; lastOrderAt: Date | null; lastStoreName: string | null; totalSpent: number },
  now = new Date(),
): string {
  if (facts.orderCount <= 0) return "Belum pernah memesan.";
  const ago = facts.lastOrderAt ? `, terakhir ${formatAgo(facts.lastOrderAt, now)}${facts.lastStoreName ? ` di ${facts.lastStoreName}` : ""}` : "";
  return `Datang ${formatNumber(facts.orderCount)} kali${ago}. Total belanja ${formatIdr(facts.totalSpent)}.`;
}

/** "Yang disukai: Kopi Susu (9×), Croissant (5×)": dishes ordered, most first, at most three. */
export function favouritesLine(items: readonly { name: string; orderCount: number }[]): string | null {
  const ordered = items
    .filter((item) => item.orderCount > 0)
    .sort((a, b) => b.orderCount - a.orderCount)
    .slice(0, 3);
  if (!ordered.length) return null;
  return `Yang disukai: ${ordered.map((item) => `${item.name} (${formatNumber(item.orderCount)}×)`).join(", ")}`;
}

/** Initials for an avatar: "Rani Putri" → "RP"; no name → "?". */
export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** A soft, stable avatar colour per customer. */
export function avatarColor(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 55% 88%)`;
}

export { SOURCE_LABELS } from "@/lib/reports/labels";

export { ledgerLabels } from "@/server/crm/labels";

export const MESSAGE_STATUS: Record<string, { label: string; tone: string }> = {
  queued: { label: "Menunggu dikirim", tone: "warn" },
  sent: { label: "Terkirim", tone: "accent" },
  delivered: { label: "Sampai", tone: "good" },
  read: { label: "Dibaca", tone: "good" },
  failed: { label: "Gagal", tone: "bad" },
  suppressed: { label: "Tidak dikirim", tone: "" },
  holdout: { label: "Sengaja tidak dikirimi", tone: "" },
};

/** One label for every reason a writer can produce: the type makes a missing one a compile error. */
export const SUPPRESSED_REASONS: Record<SuppressedReason, string> = {
  no_consent: "tidak setuju terima promo",
  not_messaged_first: "tamu belum pernah menulis ke WhatsApp kami",
  account_stopped: "tamu membalas STOP SEMUA, pesan akun ditahan",
  no_address: "tanpa nomor atau email",
  customer_inactive: "profil tidak aktif",
  template_not_approved: "isi pesan belum disetujui",
  voucher_unavailable: "voucher tidak aktif",
  campaign_cancelled: "promo dibatalkan",
  promo_cap: "sudah menerima promo minggu ini",
  customer_erased: "data pelanggan dihapus",
  email_bounced: "alamat email menolak pesan",
  email_complained: "alamat email menandai kami spam",
  promo_expired: "kedaluwarsa, tidak dikirim",
  test_customer: "pelanggan uji, alamat tidak ada di daftar uji",
  email_unconfirmed: "punya email tapi belum dikonfirmasi",
};

/** The label for a stored reason; a value from before a reason was named shows as it is. */
export function suppressedReasonLabel(reason: string): string {
  return (SUPPRESSED_REASONS as Record<string, string | undefined>)[reason] ?? reason;
}

/** Why a promo's "Tidak dikirim" were not sent, one reason each (QA N3 on #673): "Tidak dikirim: 88 tanpa nomor atau email · 3 tidak setuju terima promo." Null when none. */
export function refusedLine(refusedBy: readonly { reason: string; n: number }[]): string | null {
  const parts = refusedBy.filter((r) => r.n > 0).map((r) => `${new Intl.NumberFormat("id-ID").format(r.n)} ${suppressedReasonLabel(r.reason)}`);
  return parts.length ? `Tidak dikirim: ${parts.join(" · ")}.` : null;
}

/** The most replaced subjects a promo's result lists; the rest are counted in one line. */
const SUBJECT_NOTES_MAX = 3;

/**
 * What an email promo's result says when its subject went out replaced (#676), one line per subject:
 * "Subjek diganti jadi 'Kabar dari X' karena menyebut 'gratis'." Not a toast: the owner reads it with the
 * numbers. Empty when every subject went out as written.
 */
export function subjectReplacedNotes(replaced: readonly { subject: string; words: readonly string[]; bySender?: boolean }[]): string[] {
  const notes = replaced.slice(0, SUBJECT_NOTES_MAX).map((r) => `Subjek diganti jadi '${r.subject}' karena ${r.bySender ? "nama pengirim " : ""}menyebut ${quotedWords(r.words)}.`);
  const more = replaced.length - SUBJECT_NOTES_MAX;
  return more > 0 ? [...notes, `${new Intl.NumberFormat("id-ID").format(more)} subjek lain juga diganti.`] : notes;
}

const dayMonth = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "Asia/Jakarta" });

/**
 * Why a guest got no promo, on the customer page (PM CRM on #511): "Tidak dikirimi promo: sudah dapat
 * promo minggu ini (12 Okt)", with the day of the promo that counted. Other reasons keep their line.
 */
export function skippedLine(message: { suppressedReason: string | null; capBy: Date | null }, capDays: number): string | null {
  if (message.suppressedReason !== "promo_cap") return null;
  const window = capDays === 7 ? "minggu ini" : `dalam ${formatNumber(capDays)} hari terakhir`;
  return `Tidak dikirimi promo: sudah dapat promo ${window}${message.capBy ? ` (${dayMonth.format(message.capBy)})` : ""}`;
}

const monthName = new Intl.DateTimeFormat("id-ID", { month: "long", timeZone: "Asia/Jakarta" });
const dayOfMonth = new Intl.DateTimeFormat("id-ID", { day: "numeric", timeZone: "Asia/Jakarta" });

/** "1–19 September": the days a period covers, named as the owner reads them (PM CRM on #511). */
function periodLabel(p: { from: Date; to: Date }): string {
  const lastDay = dayOfMonth.format(new Date(Math.max(p.from.getTime(), p.to.getTime() - 1)));
  return `${lastDay === "1" ? "1" : `1\u2013${lastDay}`} ${monthName.format(p.from)}`;
}

/** "1–19 Oktober, dibanding 1–19 September": the two spans of the Ringkasan numbers. */
export function monthHeading(periods: MonthNumbers["periods"]): string {
  return `${periodLabel(periods.current)}, dibanding ${periodLabel(periods.previous)}`;
}

export interface MonthCard {
  key: "new" | "returning" | "revenue" | "points";
  label: string;
  value: number;
  format: "number" | "percent" | "rupiah";
  /** "+12 dibanding 1–19 September"; the tone says whether the change is good news. */
  change: string;
  tone: "good" | "warn" | "";
  sentence: string;
}

function change(current: number, previous: number, show: (n: number) => string, against: string): { change: string; tone: MonthCard["tone"] } {
  const diff = current - previous;
  if (diff === 0) return { change: `sama dengan ${against}`, tone: "" };
  return { change: `${diff > 0 ? "+" : "\u2212"}${show(Math.abs(diff))} dibanding ${against}`, tone: diff > 0 ? "good" : "warn" };
}

/**
 * The four numbers of Ringkasan, each with one sentence and last month beside it (#400 unit 9, spec
 * §6): new customers, customers who came back, their spend, and points not yet used in rupiah. The
 * points card is left out before a programme is saved, and for a stamp card, whose stamps have no
 * rupiah value (#588).
 */
export function monthCards(numbers: MonthNumbers, mode: string = "points"): MonthCard[] {
  const { current, previous } = numbers;
  const against = periodLabel(numbers.periods.previous);
  const rate = (f: MonthNumbers["current"]) => (f.buyers ? Math.round((f.returning / f.buyers) * 100) : 0);
  const newChange = change(current.newMembers, previous.newMembers, formatNumber, against);
  const cards: MonthCard[] = [
    {
      key: "new",
      label: "pelanggan baru",
      value: current.newMembers,
      format: "number",
      ...newChange,
      sentence:
        newChange.tone === "warn"
          ? "Lebih sedikit tamu mendaftar dibanding bulan lalu. Ingatkan kasir menanyakan nomor HP saat membayar."
          : "Tamu yang mengisi nomor HP atau email saat memesan.",
    },
    {
      key: "returning",
      label: "datang lagi",
      value: rate(current) / 100,
      format: "percent",
      ...change(rate(current), rate(previous), (n) => `${n}%`, against),
      sentence: current.buyers
        ? `${formatNumber(current.returning)} dari ${formatNumber(current.buyers)} pelanggan yang memesan bulan ini sudah pernah datang sebelumnya.`
        : "Belum ada pelanggan terdaftar yang memesan bulan ini.",
    },
    {
      key: "revenue",
      label: "belanja pelanggan terdaftar",
      value: current.memberRevenue,
      format: "rupiah",
      ...change(current.memberRevenue, previous.memberRevenue, formatIdr, against),
      sentence: "Dari pesanan selesai pelanggan terdaftar, setelah refund.",
    },
  ];
  if (mode !== "stamps" && current.pointsValue !== null && previous.pointsValue !== null) {
    cards.push({
      key: "points",
      label: "poin beredar",
      value: current.pointsValue,
      format: "rupiah",
      ...change(current.pointsValue, previous.pointsValue, formatIdr, against),
      // More points out is neither good nor bad by itself.
      tone: "",
      sentence: "Poin yang belum ditukar pelanggan, dihitung dengan perkiraan nilai 1 poin.",
    });
  }
  return cards;
}

/** "Level pelanggan: Silver 120 · Gold 30": the levels above the first, with their counts. */
export function levelsLine(tiers: readonly { name: string; members: number }[]): string | null {
  const above = tiers.slice(1);
  if (!above.length) return null;
  return `Level pelanggan: ${above.map((t) => `${t.name} ${formatNumber(t.members)}`).join(" · ")}`;
}

/** What an account message is for, in the program's own words: a stamp card has no points or levels (QA R2 of #601). */
export function accountPurposeLabel(stamps: boolean): string {
  return stamps ? "Info akun (stempel, terima kasih)" : "Info akun (poin, level, terima kasih)";
}

/**
 * What the comparison group shows, in rates the owner reads, not "50.0 poin persentase" (QA R5 of
 * #601): "Yang dikirimi promo lebih banyak datang lagi: 62,5% dibanding 12,5% yang tidak dikirimi."
 */
export function liftSentence(report: { liftPoints: number | null; treated: { conversionRate: number }; holdout: { conversionRate: number } }): string {
  if (report.liftPoints === null) return "Selisih dengan yang tidak dikirimi muncul setelah kedua kelompok punya anggota.";
  if (report.liftPoints <= 0) return "Belum terlihat tambahan dibanding yang tidak dikirimi.";
  return `Yang dikirimi promo lebih banyak datang lagi: ${formatPercent(report.treated.conversionRate, 1)} dibanding ${formatPercent(report.holdout.conversionRate, 1)} yang tidak dikirimi.`;
}
