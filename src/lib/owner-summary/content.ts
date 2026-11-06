import { formatRupiah } from "@/lib/printing/layout";

/**
 * The daily summary's text (ADR-054): a header and six lines (up to four more after the sales line when the day had order-by-WhatsApp events, ORD2-07 d4), built from figures only, so the
 * Studio preview, the outbox row and the WhatsApp message are the same string. No model writes any
 * of it: every number below comes from `SummaryFacts`, and the "Saran" line is picked by fixed rules.
 * A cashier's name is never part of the facts, so it cannot reach the message.
 */

export interface SummaryStoreFacts {
  storeId: string;
  name: string;
  /** Marked closed for the date in Studio (Tutup sementara). */
  closed: boolean;
  /** Paid orders (`SOLD`, as Laporan counts them). */
  orders: number;
  net: number;
  lastWeekNet: number;
  /**
   * Orders that reached the till and are still to be paid (on a table bill or at the counter): the store
   * was working even when nothing is paid yet (#372, review 5572836877 of #398). Missing means 0.
   */
  unpaidOrders?: number;
}

export interface SummaryFacts {
  merchantName: string;
  merchantSlug: string;
  /** Business date, YYYY-MM-DD. */
  businessDate: string;
  /** Where Studio is served, without a trailing slash; null leaves the links out. */
  studioBaseUrl: string | null;
  totals: { orders: number; net: number; lastWeekOrders: number; lastWeekNet: number; unpaidOrders?: number };
  /** Every active store, also those without sales. */
  stores: SummaryStoreFacts[];
  cancelledOrders: number;
  voidedItems: number;
  /** Rupiah of the voided items, with their customizations. */
  voidedValue: number;
  /**
   * Flagged shifts: store and opening time ("15.00"), and the cashier as Studio's Shift kasir page
   * numbers them for staff who may not see names ("Kasir 3"), never a name.
   */
  flaggedShifts: { storeName: string; openedAt: string; cashier?: string }[];
  /** `costedSales` and `itemSales` are item sales with and without a recipe (foodCostSummary). */
  foodCost: { foodCost: number; costedSales: number; itemSales: number; uncostedItems: number };
  soldOut: { dish: string; store: string }[];
  /**
   * Order-by-WhatsApp conversations of the Jakarta date with a failed message that "Menunggu staf" does not
   * already count (ADR-090, part d4; PM, #893): a count only, never a number or a message. Missing means 0.
   */
  waOrderAttention?: number;
  lowIngredients: { ingredient: string; store: string }[];
  /**
   * Order-by-WhatsApp figures of the date (ORD2-07 d4, PM text of 5 Nov 2026): orders that reached the till and were
   * not cancelled with their integer-rupiah total, orders and drafts cancelled or not carried on, conversations
   * waiting for staff, and the AI quota when 80 percent or more is used. Counts and amounts only: no guest name or
   * number. Missing means nothing happened.
   */
  waOrder?: {
    orders: number;
    total: number;
    stopped: number;
    waiting: number;
    quota: { percent: number; used: number; limit: number } | null;
  };
  /*
   * Hook for #151 (profit and loss): when that report lands, add `netProfit: number | null` here, fill
   * it in loadSummaryFacts from the P&L of the same date, and put "laba bersih" on line 1. Not built
   * yet so this summary does not depend on #151.
   */
}

export interface SummaryContent {
  header: string;
  /**
   * Six in this order: sales, stores, cancellations, shifts, stock and food cost, suggestion. Order-by-WhatsApp
   * lines (at most four, only for what happened) come right after the sales line.
   */
  lines: string[];
  body: string;
}

/** A store more than this far from the same weekday last week is named on line 2. */
export const STORE_CHANGE_PERCENT = 20;
/** WhatsApp's limit for a template message body. */
export const MAX_BODY = 1024;

const DAYS = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

export function weekdayOf(date: string): string {
  return DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** "Kamis 16 Okt". */
export function dayLabel(date: string): string {
  return `${weekdayOf(date)} ${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
}

/** Integer rupiah in the short form people say: Rp850 rb, Rp18,4 jt, Rp1,2 M. */
export function shortIdr(amount: number): string {
  if (!Number.isInteger(amount)) throw new Error("IDR amounts must be integer rupiah");
  const sign = amount < 0 ? "-" : "";
  const value = Math.abs(amount);
  const tenths = (divisor: number) => {
    const t = Math.round(value / (divisor / 10));
    return t % 10 === 0 ? String(t / 10) : `${Math.floor(t / 10)},${t % 10}`;
  };
  if (value >= 999_950_000) return `${sign}Rp${tenths(1_000_000_000)} M`;
  if (value >= 999_500) return `${sign}Rp${tenths(1_000_000)} jt`;
  if (value >= 1000) return `${sign}Rp${Math.round(value / 1000)} rb`;
  return `${sign}Rp${value}`;
}

/** Whole percent change, or null when there is nothing to compare with. */
export function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) * 100) / previous);
}

function changeText(current: number, previous: number, weekday: string): string {
  const change = percentChange(current, previous);
  if (change === null) return `${weekday} lalu belum ada penjualan`;
  if (change === 0) return `sama dengan ${weekday} lalu`;
  return `${change > 0 ? "naik" : "turun"} ${Math.abs(change)}% dari ${weekday} lalu`;
}

/**
 * How each flagged shift is named: "Store 15.00", with "(Kasir N)" added when two shifts share a store
 * and opening minute, and "(2 shift)" when even that is the same, so no two names in a line are alike.
 */
export function shiftLabels(shifts: readonly { storeName: string; openedAt: string; cashier?: string }[]): string[] {
  const base = (s: (typeof shifts)[number]) => `${s.storeName} ${s.openedAt}`;
  const count = (keys: string[]) => keys.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<string, number>());
  const bases = count(shifts.map(base));
  const labels = shifts.map((s) => (bases.get(base(s))! > 1 && s.cashier ? `${base(s)} (${s.cashier})` : base(s)));
  const seen = count(labels);
  return [...new Set(labels)].map((label) => (seen.get(label)! > 1 ? `${label} (${seen.get(label)} shift)` : label));
}

/** "A, B dan 2 lainnya". */
function names(items: string[], max = 2): string {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  if (rest > 0) return `${shown.join(", ")} dan ${rest} lainnya`;
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} dan ${shown[shown.length - 1]}`;
}

interface Line {
  text: string;
  link: string | null;
  /** Lower goes first when the body is too long. */
  linkPriority: number;
}

export function buildSummary(input: SummaryFacts): SummaryContent {
  const facts = cleanFacts(input);
  const date = facts.businessDate;
  const weekday = weekdayOf(date);
  const studio = facts.studioBaseUrl ? `${facts.studioBaseUrl}/admin/m/${facts.merchantSlug}` : null;
  const page = (path: string) => (studio ? `${studio}/${path}` : null);
  const range = `from=${date}&to=${date}`;
  const { totals } = facts;

  // 1. Sales: the Laporan page's "Penjualan bersih" for the date.
  // Sales are paid orders only (#372); orders still on a bill or unpaid at the counter are named, not
  // counted, so a working day never reads as one without sales.
  const unpaid = totals.unpaidOrders ?? 0;
  const lastWeek = `${weekday} lalu ${totals.lastWeekNet > 0 ? shortIdr(totals.lastWeekNet) : "juga belum ada"}`;
  const sales: Line = {
    text:
      totals.orders === 0
        ? unpaid > 0
          ? `Belum ada penjualan dibayar, ${unpaid} pesanan belum dibayar; ${lastWeek}.`
          : `Belum ada penjualan tercatat, ${lastWeek}.`
        : `Penjualan bersih *${shortIdr(totals.net)}* dari ${totals.orders} pesanan, ${changeText(totals.net, totals.lastWeekNet, weekday)}${unpaid > 0 ? `; ${unpaid} pesanan belum dibayar` : ""}.`,
    link: page(`sales?${range}`),
    linkPriority: 6,
  };

  // 2. Stores: closed, open without a sale, or more than STORE_CHANGE_PERCENT from last week.
  const open = facts.stores.filter((s) => !s.closed);
  const closed = facts.stores.filter((s) => s.closed);
  // Working but nothing paid yet: orders on a bill or unpaid at the counter. Only a store with neither is silent.
  const unpaidOnly = open.filter((s) => s.orders === 0 && (s.unpaidOrders ?? 0) > 0);
  const silent = open.filter((s) => s.orders === 0 && !s.unpaidOrders);
  // Sold today but nothing on the same weekday last week: no comparison, so never "within ±20%".
  const fresh = open.filter((s) => s.orders > 0 && s.lastWeekNet <= 0);
  const moved = open
    .filter((s) => s.orders > 0)
    .map((s) => ({ store: s, change: percentChange(s.net, s.lastWeekNet) }))
    .filter((m): m is { store: SummaryStoreFacts; change: number } => m.change !== null && Math.abs(m.change) > STORE_CHANGE_PERCENT)
    .sort((x, y) => Math.abs(y.change) - Math.abs(x.change));
  const storeParts: string[] = [];
  if (facts.stores.length === 1) {
    const only = facts.stores[0];
    if (only.closed) storeParts.push("Toko ditandai tutup hari ini");
    else if (only.orders === 0 && only.unpaidOrders) storeParts.push(`Toko buka, ${only.unpaidOrders} pesanan belum dibayar`);
    else if (only.orders === 0) storeParts.push("Toko buka tapi tanpa penjualan, perlu dicek (kasir atau internet)");
    else storeParts.push(`Rata-rata per pesanan ${shortIdr(Math.round(only.net / only.orders))}`);
  } else {
    if (moved.length) storeParts.push(names(moved.map((m) => `${m.store.name} ${m.change > 0 ? "naik" : "turun"} ${Math.abs(m.change)}%`)));
    if (closed.length) storeParts.push(`${names(closed.map((s) => s.name))} tutup hari ini`);
    if (unpaidOnly.length) storeParts.push(names(unpaidOnly.map((s) => `${s.name} ${s.unpaidOrders} pesanan belum dibayar`)));
    if (silent.length) storeParts.push(`${names(silent.map((s) => s.name))} buka tanpa penjualan, perlu dicek (kasir atau internet)`);
    const selling = open.filter((s) => s.orders > 0);
    // After a semicolon the sentence goes on in lower case (#501).
    if (fresh.length && fresh.length === selling.length) storeParts.push(`${storeParts.length ? "belum" : "Belum"} ada pembanding ${weekday} lalu`);
    else if (fresh.length) storeParts.push(`${names(fresh.map((s) => s.name))} belum ada pembanding ${weekday} lalu`);
    // Reached only when every store sold today and last week, each within the band.
    if (!storeParts.length) storeParts.push(`Semua ${facts.stores.length} cabang dalam ±${STORE_CHANGE_PERCENT}% dari ${weekday} lalu`);
  }
  const stores: Line = { text: `${storeParts.join("; ")}.`, link: moved.length || silent.length || unpaidOnly.length || fresh.length ? page(`sales?${range}`) : null, linkPriority: 2 };

  // 3. Cancellations and voids.
  const cancelParts: string[] = [];
  if (facts.cancelledOrders) cancelParts.push(`${facts.cancelledOrders} pesanan dibatalkan`);
  if (facts.voidedItems) cancelParts.push(`${facts.voidedItems} item dibatalkan (${shortIdr(facts.voidedValue)})`);
  const cancels: Line = cancelParts.length
    ? {
        text: `Batal: ${cancelParts.join(", ")}.`,
        // The cancelled filter shows only whole orders; voided items sit on orders that went through.
        link: page(facts.cancelledOrders && !facts.voidedItems ? `orders?${range}&status=cancelled` : `orders?${range}`),
        linkPriority: 3,
      }
    : { text: "Tidak ada pesanan atau item yang dibatalkan.", link: null, linkPriority: 0 };

  // 4. Cashier shifts worth a look: store and time, and "Kasir N" only to tell two alike apart; never a name.
  const labels = shiftLabels(facts.flaggedShifts);
  const shifts: Line = facts.flaggedShifts.length
    ? {
        text: `${facts.flaggedShifts.length} shift perlu dilihat: ${names(labels)}.`,
        link: page(`anomalies?${range}`),
        linkPriority: 5,
      }
    : { text: "Tidak ada shift kasir yang perlu dilihat.", link: null, linkPriority: 0 };

  // 5. Food cost (uncosted sales are named, never counted as 0) and stock.
  const fc = facts.foodCost;
  const stockParts: string[] = [];
  if (fc.costedSales > 0) {
    const coverage = fc.itemSales > 0 ? Math.round((fc.costedSales * 100) / fc.itemSales) : 0;
    stockParts.push(`Food cost ${Math.round((fc.foodCost * 100) / fc.costedSales)}% dari penjualan menu yang punya resep (resep mencakup ${coverage}% penjualan)`);
  } else if (fc.itemSales > 0) {
    stockParts.push(`Food cost belum dihitung: ${fc.uncostedItems > 0 ? `${fc.uncostedItems} item terjual` : "item terjual"} belum punya resep`);
  }
  if (facts.soldOut.length) stockParts.push(`habis: ${names(facts.soldOut.map((s) => `${s.dish} (${s.store})`))}`);
  if (facts.lowIngredients.length) stockParts.push(`${facts.lowIngredients.length} bahan menipis`);
  const stock: Line = {
    text: stockParts.length ? `${capitalize(stockParts.join("; "))}.` : "Stok: tidak ada menu habis atau bahan menipis.",
    // The link goes where the issue is. A sold-out dish takes priority (Stok barang jadi), since the line
    // can link only one page; a low ingredient goes to Bahan & resep. Otherwise the food cost figure links
    // to the ingredients and their costs, the page it is computed from (no food cost report page yet).
    link: facts.soldOut.length
      ? page("stock")
      : facts.lowIngredients.length || fc.itemSales > 0
        ? page("stock/ingredients")
        : null,
    linkPriority: 1,
  };

  const advice = suggest(facts, { moved, silent }, labels);
  // The list of waiting guests is the card on Ringkasan, so the link is Studio's home; it is the first link dropped when the body is too long.
  const suggestion: Line = { text: advice.text, link: advice.waOrder ? studio : null, linkPriority: 0 };

  // A * in the merchant's name would end the header's bold early, so it is left out.
  const header = `${oneLine(facts.merchantName.replace(/\*/g, " "))} · ${dayLabel(date)}`;
  const rest = [stores, cancels, shifts, stock, suggestion];
  // The WhatsApp lines are extra: when the body would pass WhatsApp's limit even without links, they go in WA_DROP_ORDER,
  // so "Menunggu staf" (guests who need people) is the last to go.
  const wa = waOrderLines(facts.waOrder);
  const dropped = new Set<string>();
  for (let step = 0; step < WA_DROP_ORDER.length; step++) {
    try {
      return fit(header, [sales, ...wa.filter((l) => !dropped.has(l.key)), ...rest], studio);
    } catch {
      // Too long: drop the next one.
    }
    dropped.add(WA_DROP_ORDER[step]);
  }
  return fit(header, [sales, ...rest], studio);
}

/** Which order-by-WhatsApp line goes first when the body is too long: the quota, then the cancelled, then the orders, then the waiting. */
const WA_DROP_ORDER = ["quota", "stopped", "orders", "waiting"] as const;

/** The order-by-WhatsApp lines, each only for something that happened (ORD2-07 d4). Counts and rupiah, never a person. */
function waOrderLines(wa: SummaryFacts["waOrder"]): (Line & { key: (typeof WA_DROP_ORDER)[number] })[] {
  if (!wa) return [];
  const lines: { key: (typeof WA_DROP_ORDER)[number]; text: string }[] = [];
  if (wa.orders > 0) lines.push({ key: "orders", text: `Pesanan WhatsApp masuk: ${wa.orders} pesanan, Rp${formatRupiah(wa.total)}.` });
  if (wa.stopped > 0) lines.push({ key: "stopped", text: `Dibatalkan atau tidak dilanjutkan: ${wa.stopped}.` });
  if (wa.waiting > 0) lines.push({ key: "waiting", text: `Menunggu staf: ${wa.waiting} percakapan.` });
  if (wa.quota) lines.push({ key: "quota", text: `Kuota pesanan AI terpakai ${wa.quota.percent} persen (${formatRupiah(wa.quota.used)} dari ${formatRupiah(wa.quota.limit)}) bulan ini.` });
  return lines.map((l) => ({ ...l, link: null, linkPriority: 0 }));
}

function cleanFacts(facts: SummaryFacts): SummaryFacts {
  return {
    ...facts,
    stores: facts.stores.map((s) => ({ ...s, name: oneLine(s.name) })),
    flaggedShifts: facts.flaggedShifts.map((s) => ({ ...s, storeName: oneLine(s.storeName), ...(s.cashier ? { cashier: oneLine(s.cashier) } : {}) })),
    soldOut: facts.soldOut.map((s) => ({ dish: oneLine(s.dish), store: oneLine(s.store) })),
    lowIngredients: facts.lowIngredients.map((s) => ({ ingredient: oneLine(s.ingredient), store: oneLine(s.store) })),
  };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The one suggested action, by fixed priority: a shift to look at, a store open without a sale, order-by-WhatsApp
 * guests waiting or unanswered, the store that moved most, a sold-out dish, a low ingredient, missing recipes. Each names only what the
 * facts hold.
 */
function suggest(
  facts: SummaryFacts,
  found: { moved: { store: SummaryStoreFacts; change: number }[]; silent: SummaryStoreFacts[] },
  /** The shift line's own labels, so the suggestion names the first shift the same way. */
  shiftNames: readonly string[],
): { text: string; waOrder?: true } {
  const weekday = weekdayOf(facts.businessDate);
  if (shiftNames.length) return { text: `Saran: buka shift ${shiftNames[0]} di Studio dan tanyakan ke kasirnya sebelum menilai.` };
  const silent = found.silent[0];
  if (silent) return { text: `Saran: cek kasir dan internet di ${silent.name} sebelum buka besok.` };
  // PM ordering (5 Nov 2026): after a flagged shift and a silent store, before the store that dropped. Same words for one or many.
  const waiting = facts.waOrderAttention ?? 0;
  if (waiting > 0) return { text: `Saran: ${waiting} percakapan WhatsApp hari ini perlu staf atau gagal dibalas agen. Buka beranda Studio untuk melihatnya.`, waOrder: true };
  const drop = found.moved.find((m) => m.change < 0);
  if (drop) return { text: `Saran: cari tahu apa yang berbeda di ${drop.store.name} dibanding ${weekday} lalu.` };
  const out = facts.soldOut[0];
  if (out) return { text: `Saran: siapkan stok ${out.dish} di ${out.store} untuk besok.` };
  const low = facts.lowIngredients[0];
  if (low) return { text: `Saran: belanja ${low.ingredient} untuk ${low.store}.` };
  const fc = facts.foodCost;
  if (fc.itemSales > 0 && fc.costedSales * 2 < fc.itemSales) return { text: "Saran: lengkapi resep menu yang terjual agar food cost lebih tepat." };
  return { text: "Saran: tidak ada yang perlu ditindak hari ini." };
}

/** Joins the parts, dropping links from the least important lines until the body fits WhatsApp's limit. */
function fit(header: string, parts: Line[], studio: string | null): SummaryContent {
  const lines = (withLinks: Set<Line>) => parts.map((p) => (p.link && withLinks.has(p) ? `${p.text} Lihat ${p.link}` : p.text));
  const keep = new Set(parts.filter((p) => p.link));
  const order = [...keep].sort((a, b) => a.linkPriority - b.linkPriority);
  let current = lines(keep);
  while (renderBody(header, current, studio).length > MAX_BODY && order.length) {
    keep.delete(order.shift()!);
    current = lines(keep);
  }
  const body = renderBody(header, current, studio);
  if (body.length > MAX_BODY) throw new Error("Daily summary longer than WhatsApp allows");
  return { header, lines: current, body };
}

/** The names the header and the six lines are stored under with each message (`variables`). */
export const SUMMARY_TEMPLATE_VARIABLES = ["judul", "baris_1", "baris_2", "baris_3", "baris_4", "baris_5", "baris_6"] as const;

/** A template with its numbered parameters filled, as the recipient reads it. */
export function fillTemplate(text: string, values: readonly string[]): string {
  return text.replace(/\{\{(\d+)\}\}/g, (_, n: string) => values[Number(n) - 1] ?? "");
}

/**
 * The message as it is sent (teks-pesan §6, canvas v61): the header in bold, the six lines without
 * numbers (the numbers were only needed by a provider template), and Studio's address at the end
 * when it is known.
 */
export function renderBody(header: string, lines: readonly string[], studio: string | null = null): string {
  const end = studio ? `\n\nBuka Studio lewat ${studio} untuk detailnya.` : "";
  return `*${header}*\n\n${lines.join("\n")}${end}`;
}

/** The header and lines by name, stored with each message. */
export function summaryVariables(content: Pick<SummaryContent, "header" | "lines">): Record<string, string> {
  const values = [content.header, ...content.lines];
  // The six fixed names always, and baris_7 and on for the order-by-WhatsApp lines a day may add.
  const keys = [...SUMMARY_TEMPLATE_VARIABLES, ...values.slice(SUMMARY_TEMPLATE_VARIABLES.length).map((_, i) => `baris_${SUMMARY_TEMPLATE_VARIABLES.length + i}`)];
  return Object.fromEntries(keys.map((key, i) => [key, values[i] ?? ""]));
}

/** The confirmation a new recipient gets first; the link opens a page with only the merchant's name. */
export const CONSENT_TEMPLATE_TEXT =
  "Halo {{1}}, {{2}} ingin mengirim ringkasan penjualan harian ke nomor ini lewat WhatsApp. Setuju atau tolak di sini: {{3}}";
export const CONSENT_TEMPLATE_VARIABLES = ["nama", "usaha", "tautan"] as const;

export function consentBody(name: string, merchantName: string, link: string): string {
  return fillTemplate(CONSENT_TEMPLATE_TEXT, [oneLine(name), oneLine(merchantName), link]);
}

/**
 * The confirmation link as Studio may show it: the token is the only thing that lets someone answer
 * for the recipient, so the stored body masks it and the real link lives only in the variables.
 */
export function maskConsentLink(link: string): string {
  return link.replace(/\/setuju\/[^/\s]+$/, "/setuju/•••");
}

/** Text from staff (store, dish, ingredient names) on one line, as a template parameter must be. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
