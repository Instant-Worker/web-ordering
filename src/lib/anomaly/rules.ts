import { formatIdr } from "@/lib/ordering/cart";

/*
 * Rules that say whether a closed cashier shift looks different from normal (ADR-053). They are plain
 * arithmetic on integers, so the same data always gives the same score, and every point comes with a
 * sentence that names the numbers behind it. The words describe a number, never a cause: a long void
 * list can be a group order changed at the table.
 */

export const SIGNALS = ["void_after_print", "manual_discount", "cash_difference", "void_in_window"] as const;
export type Signal = (typeof SIGNALS)[number];
/**
 * The signals whose warning threshold the owner sets in Studio (`shift_anomaly_threshold_changes`).
 * `void_in_window` keeps its fixed rule: it only adds to the score when a cashier's correction-window
 * voids are far above the other cashiers' at the store (#301, PM decision).
 */
export const THRESHOLD_SIGNALS = ["void_after_print", "manual_discount", "cash_difference"] as const satisfies readonly Signal[];
export type ThresholdSignal = (typeof THRESHOLD_SIGNALS)[number];

/**
 * Events that flag a shift whenever they happen, with no baseline and no threshold the owner sets:
 * a member voucher whose discount was given twice (#145, ADR-062), and member vouchers used at the
 * till for one number `MEMBER_REDEEM_REPEAT_AT` times or more in one shift (#403, ADR-077), and a number
 * the cashier gave to `NUMBER_EARN_REPEAT_AT` or more earning orders in one shift, or a staff number
 * given to one (#608, PM on #610). Not in
 * `SIGNALS`, so the threshold panel and the owner's labels never see them.
 */
export const EVENT_SIGNALS = ["voucher_double_use", "member_redeem_repeat", "number_earn_repeat", "staff_number_earn", "number_replaced"] as const;

/**
 * Uses of member vouchers at the till for the same number in one shift that flag it (#403, ADR-077).
 * PM approved 3 on #607, to be revisited with pilot data. Every use counts, also one removed again,
 * so use, remove, use is two. It only flags the shift report; it never blocks the cashier.
 */
export const MEMBER_REDEEM_REPEAT_AT = 3;

/**
 * Orders in one cashier shift that one number earns points or stamps on, counted only where the cashier
 * put the number on the order (typed in the cart or kept by "Cari", #608), that flag the shift (PM on
 * #610, R-CTR-3-26). ASSUMPTION (PM): 3, to be revisited with pilot data, as `MEMBER_REDEEM_REPEAT_AT`.
 * A regular who comes back three times in a shift, or a cashier collecting a stranger's points on
 * their own number: the report shows the number, never a cause. It only flags; it never blocks.
 */
export const NUMBER_EARN_REPEAT_AT = 3;
export type EventSignal = (typeof EVENT_SIGNALS)[number];

/** What one closed shift did, in integer rupiah. */
export interface ShiftMetrics {
  /** Every line rung up on the shift's orders, voided lines included. */
  rungUp: number;
  /** Subtotal of the shift's orders that were not cancelled. */
  subtotal: number;
  /**
   * Portions (sum of qty) of dishes voided once the kitchen had them (ticket out, moved on from the
   * queue, or past the 2-minute correction window, #301) or their bill or receipt was printed.
   */
  voidAfterPrintCount: number;
  voidAfterPrintValue: number;
  /**
   * Portions voided in the 2-minute correction window, with no PIN (#301): their own, lighter signal
   * (`void_in_window`). Absent on rows scored before RULES_VERSION 5, which left them out.
   */
  voidInWindowCount?: number;
  voidInWindowValue?: number;
  /** Discounts a cashier typed (not a promo, not a member voucher). */
  manualDiscountCount: number;
  manualDiscountValue: number;
  /**
   * The part of `manualDiscountValue` a manager approved with a PIN (#158). It still counts, at
   * `APPROVED_DISCOUNT_WEIGHT_PERCENT`. Absent on rows written before the approval log existed.
   */
  manualDiscountApprovedValue?: number;
  /** Counted minus expected cash; null when the drawer was not counted. */
  cashDifference: number | null;
  /**
   * Member vouchers whose discount was given twice: the order was paid after its voucher went to another
   * order (#145, ADR-062), and their rupiah. Absent on rows written before rules 4.
   */
  voucherDoubleUseCount?: number;
  voucherDoubleUseValue?: number;
  /**
   * Numbers with `MEMBER_REDEEM_REPEAT_AT` or more uses of member vouchers at the till in the shift
   * (#403), masked: `count` is every use, `removed` how many were taken off again, `amount` the rupiah
   * of the uses less the removals. Absent on rows written before rules 6.
   */
  memberRedeemRepeats?: { phone: string; count: number; removed?: number; amount: number }[];
  /**
   * Numbers the cashier gave to completed orders that earn (#608, PM on #610), masked, kept only when
   * `count` (the orders) reaches `NUMBER_EARN_REPEAT_AT` or the number is a staff member's or the
   * store's own (`staff`). `amount` is the orders' grand total. Absent on rows written before rules 7.
   */
  numberEarnings?: { phone: string; count: number; amount: number; staff: boolean }[];
  /**
   * Orders whose number the cashier replaced in the shift (QA M1 on #610), masked: one is enough to
   * flag, so the owner sees every replacement. A guest's proof of a new number is not counted. Absent
   * on rows written before rules 8.
   */
  numberReplacements?: { orderNo: string; from: string; to: string }[];
}

/**
 * Per signal: the warning threshold the owner can change in Studio (`threshold`, in `unit`), below
 * which nothing is said; `minIqr` keeps a store whose shifts are all alike from flagging a small
 * change; `large` is the rupiah amount worth a look when there is no history yet. One dish voided
 * after printing is part of a normal day, so voids start at two. Rates are basis points (1% = 100);
 * the cash difference is rupiah. Defaults for a café the size of the launch merchant.
 */
export const SIGNAL_RULES: Record<Signal, { unit: "count" | "rupiah"; threshold: number; min: number; max: number; minIqr: number; large: number }> = {
  void_after_print: { unit: "count", threshold: 2, min: 1, max: 50, minIqr: 300, large: 150_000 },
  manual_discount: { unit: "rupiah", threshold: 50_000, min: 1_000, max: 5_000_000, minIqr: 300, large: 150_000 },
  cash_difference: { unit: "rupiah", threshold: 20_000, min: 1_000, max: 5_000_000, minIqr: 10_000, large: 50_000 },
  // Fixing a slip is normal: nothing below three dishes, never judged without other cashiers'
  // history (no `large`), and only far above their usual (#301).
  void_in_window: { unit: "count", threshold: 3, min: 1, max: 50, minIqr: 300, large: Number.POSITIVE_INFINITY },
};

/** The warning threshold per signal a merchant uses: its own value, or the default. */
export type Thresholds = Record<Signal, number>;
export const DEFAULT_THRESHOLDS: Thresholds = {
  void_after_print: SIGNAL_RULES.void_after_print.threshold,
  manual_discount: SIGNAL_RULES.manual_discount.threshold,
  cash_difference: SIGNAL_RULES.cash_difference.threshold,
  void_in_window: SIGNAL_RULES.void_in_window.threshold,
};

/** "≥ 2 item per shift", "≥ Rp20.000". */
export function formatThreshold(signal: Signal, value: number): string {
  return SIGNAL_RULES[signal].unit === "count" ? `${value} item per shift` : formatIdr(value);
}

export const BASELINE_DAYS = 28;
export const MIN_STORE_SHIFTS = 8;
export const MIN_CASHIER_SHIFTS = 5;
/** Tukey's fence: above Q3 + 1.5 × IQR. A signal the owner keeps calling normal uses 3. */
export const FENCE_K = 1.5;
export const RELAXED_FENCE_K = 3;
export const POINTS = { store: 30, cashier: 20, far: 10, noHistory: 30, inWindow: 15 } as const;
export const FLAG_AT = 30;
/**
 * 2: voids count portions, not lines, and a void of at least `large` rupiah is judged even under the
 * item threshold (#191).
 * 3: a manual discount a manager approved with a PIN counts at `APPROVED_DISCOUNT_WEIGHT_PERCENT` (#158),
 * so shifts scored before it are scored again.
 * 4: a member voucher whose discount was given twice flags the shift (#145, ADR-062).
 * 5: a void more than 2 minutes after the order counts as after the kitchen even without a ticket, and
 * voids in the 2-minute correction window are their own lighter signal, `void_in_window` (#301). Shifts
 * scored at 4 are scored again, so each row carries both the double-used vouchers and the window voids.
 * 6: member vouchers used at the till for one number 3 or more times in a shift flag it,
 * `member_redeem_repeat` (#403, ADR-077).
 * 7: a number the cashier gave to 3 or more earning orders in a shift flags it (`number_earn_repeat`),
 * and so does a staff or store number on one (`staff_number_earn`) (#608, PM on #610).
 * 8: a number the cashier replaced on an order flags the shift (`number_replaced`), and a number the
 * guest proved at the till no longer counts as one the cashier gave (QA M1 on #610).
 */
export const RULES_VERSION = 8;
/** A manual discount a manager approved counts for this share of its rupiah. */
export const APPROVED_DISCOUNT_WEIGHT_PERCENT = 50;

/** Manual discounts as judged: unapproved in full, approved at the lower weight. Integer rupiah. */
export function weightedDiscount(m: ShiftMetrics): number {
  const approved = Math.min(m.manualDiscountApprovedValue ?? 0, m.manualDiscountValue);
  return m.manualDiscountValue - approved + Math.floor((approved * APPROVED_DISCOUNT_WEIGHT_PERCENT) / 100);
}

/** The number a signal is judged on: a rate in basis points, or rupiah for the cash difference. */
export function signalValue(signal: Signal, m: ShiftMetrics): number | null {
  if (signal === "void_after_print") return m.rungUp > 0 ? Math.round((m.voidAfterPrintValue * 10_000) / m.rungUp) : 0;
  if (signal === "void_in_window") return m.rungUp > 0 ? Math.round(((m.voidInWindowValue ?? 0) * 10_000) / m.rungUp) : 0;
  if (signal === "manual_discount") return m.subtotal > 0 ? Math.round((weightedDiscount(m) * 10_000) / m.subtotal) : 0;
  return m.cashDifference === null ? null : Math.abs(m.cashDifference);
}

/** The rupiah amount a signal is about. */
function signalAmount(signal: Signal, m: ShiftMetrics): number {
  if (signal === "void_after_print") return m.voidAfterPrintValue;
  if (signal === "void_in_window") return m.voidInWindowValue ?? 0;
  if (signal === "manual_discount") return weightedDiscount(m);
  return Math.abs(m.cashDifference ?? 0);
}

export interface Quartiles {
  n: number;
  q1: number;
  median: number;
  q3: number;
}

/** Nearest-rank quartiles: always one of the values, so integers stay integers. */
export function quartiles(values: readonly number[]): Quartiles | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
  return { n: sorted.length, q1: rank(0.25), median: rank(0.5), q3: rank(0.75) };
}

export function fence(q: Quartiles, k: number, minIqr: number): number {
  return q.q3 + Math.ceil(k * Math.max(q.q3 - q.q1, minIqr));
}

export interface Reason {
  signal: Signal | EventSignal;
  points: number;
  /** The judged number: basis points, or rupiah for the cash difference. */
  value: number;
  amount: number;
  count: number | null;
  storeMedian: number | null;
  cashierMedian: number | null;
  /** A full sentence for Studio. */
  text: string;
  /** A short phrase for one-line summaries (#153). */
  short: string;
}

export interface ShiftScore {
  score: number;
  flagged: boolean;
  reasons: Reason[];
}

export type Baselines = Record<Signal, { store: readonly number[]; cashier: readonly number[] }>;

/** "4,1%" from 410 basis points. */
export function formatBasisPoints(bp: number): string {
  const tenths = Math.round(Math.abs(bp) / 10);
  return `${bp < 0 && tenths > 0 ? "-" : ""}${Math.floor(tenths / 10)},${tenths % 10}%`;
}

const shown = (signal: Signal, value: number) => (signal === "cash_difference" ? formatIdr(value) : formatBasisPoints(value));

function describe(signal: Signal, m: ShiftMetrics, value: number, store: Quartiles | null, cashier: Quartiles | null, noHistory: boolean) {
  let text: string;
  let short: string;
  if (signal === "void_after_print") {
    text = `${m.voidAfterPrintCount} item dibatalkan setelah sampai di dapur atau tercetak: ${formatIdr(m.voidAfterPrintValue)}, ${formatBasisPoints(value)} dari nilai pesanan shift.`;
    short = `item batal ${formatBasisPoints(value)}`;
  } else if (signal === "void_in_window") {
    text = `${m.voidInWindowCount ?? 0} item dibatalkan dalam masa koreksi 2 menit, tanpa PIN: ${formatIdr(m.voidInWindowValue ?? 0)}, ${formatBasisPoints(value)} dari nilai pesanan shift.`;
    short = `koreksi 2 menit ${formatBasisPoints(value)}`;
  } else if (signal === "manual_discount") {
    const approved = m.manualDiscountApprovedValue ?? 0;
    text = `Diskon manual ${m.manualDiscountCount} kali: ${formatIdr(m.manualDiscountValue)}${
      approved > 0 ? ` (${formatIdr(approved)} disetujui manajer, dihitung ${APPROVED_DISCOUNT_WEIGHT_PERCENT}%)` : ""
    }, ${formatBasisPoints(value)} dari subtotal.`;
    short = `diskon manual ${formatBasisPoints(value)}`;
  } else {
    const diff = m.cashDifference ?? 0;
    text = `Selisih kas ${diff < 0 ? "kurang" : "lebih"} ${formatIdr(Math.abs(diff))} saat tutup shift.`;
    short = `selisih kas ${diff < 0 ? "kurang" : "lebih"} ${formatIdr(Math.abs(diff))}`;
  }
  const usual = [
    store && store.n >= MIN_STORE_SHIFTS ? `${shown(signal, store.median)} ${signal === "void_in_window" ? "untuk kasir lain di cabang ini" : "di cabang ini"}` : null,
    cashier && cashier.n >= MIN_CASHIER_SHIFTS ? `${shown(signal, cashier.median)} untuk kasir ini` : null,
  ].filter(Boolean);
  if (usual.length) {
    text += ` Biasanya (median ${BASELINE_DAYS} hari) ${usual.join(" dan ")}.`;
    short += ` (biasanya ${shown(signal, (store && store.n >= MIN_STORE_SHIFTS ? store : cashier)!.median)})`;
  }
  if (noHistory) text += ` Riwayat ${BASELINE_DAYS} hari belum cukup untuk dibandingkan; jumlahnya di atas ${formatIdr(SIGNAL_RULES[signal].large)}.`;
  return { text, short };
}

/**
 * Scores one shift against its store's and its cashier's earlier shifts. `relaxed` holds the signals
 * this store's owner keeps marking "wajar" (see `relaxedSignals`).
 */
export function scoreShift(
  metrics: ShiftMetrics,
  baselines: Baselines,
  relaxed: ReadonlySet<Signal> = new Set(),
  thresholds: Thresholds = DEFAULT_THRESHOLDS,
): ShiftScore {
  const reasons: Reason[] = [];
  for (const signal of SIGNALS) {
    const value = signalValue(signal, metrics);
    const amount = signalAmount(signal, metrics);
    const rule = SIGNAL_RULES[signal];
    const count =
      signal === "void_after_print" ? metrics.voidAfterPrintCount
      : signal === "void_in_window" ? (metrics.voidInWindowCount ?? 0)
      : signal === "manual_discount" ? metrics.manualDiscountCount
      : null;
    if (value === null) continue;
    // Under the threshold nothing is said, except that a void worth `large` or more is always judged:
    // one line of eight dishes is one large void, not a normal day (#191).
    const underThreshold = rule.unit === "count" ? (count ?? 0) < thresholds[signal] && amount < rule.large : amount < thresholds[signal];
    if (underThreshold) continue;
    const k = relaxed.has(signal) ? RELAXED_FENCE_K : FENCE_K;
    const store = quartiles(baselines[signal].store);
    const cashier = quartiles(baselines[signal].cashier);
    const storeUsable = store !== null && store.n >= MIN_STORE_SHIFTS;
    const cashierUsable = cashier !== null && cashier.n >= MIN_CASHIER_SHIFTS;
    let points = 0;
    if (signal === "void_in_window") {
      // Its baseline is the other cashiers' shifts at the store (see `history`). It adds a little,
      // and only far above their usual: an honest slip never moves the score (#301).
      if (storeUsable && value > fence(store, 2 * k, rule.minIqr)) points = POINTS.inWindow;
      if (points === 0) continue;
      reasons.push({
        signal, points, value, amount, count, storeMedian: store!.median, cashierMedian: null,
        ...describe(signal, metrics, value, store, null, false),
      });
      continue;
    }
    if (storeUsable && value > fence(store, k, rule.minIqr)) {
      points += POINTS.store;
      if (value > fence(store, 2 * k, rule.minIqr)) points += POINTS.far;
    }
    if (cashierUsable && value > fence(cashier, k, rule.minIqr)) points += POINTS.cashier;
    const noHistory = !storeUsable && !cashierUsable && amount >= rule.large;
    if (noHistory) points += POINTS.noHistory;
    if (points === 0) continue;
    const words = describe(signal, metrics, value, storeUsable ? store : null, cashierUsable ? cashier : null, noHistory);
    reasons.push({
      signal,
      points,
      value,
      amount,
      count,
      storeMedian: storeUsable ? store.median : null,
      cashierMedian: cashierUsable ? cashier.median : null,
      ...words,
    });
  }
  // Should never happen, so once is worth a look whatever the history (PM decision on #145).
  const doubleUses = metrics.voucherDoubleUseCount ?? 0;
  if (doubleUses > 0) {
    const amount = metrics.voucherDoubleUseValue ?? 0;
    reasons.push({
      signal: "voucher_double_use",
      points: FLAG_AT,
      value: amount,
      amount,
      count: doubleUses,
      storeMedian: null,
      cashierMedian: null,
      text: `Voucher terpakai ganda pada ${doubleUses} pesanan: potongan ${formatIdr(amount)} diberikan lagi setelah vouchernya dipakai pesanan lain.`,
      short: `voucher terpakai ganda ${formatIdr(amount)}`,
    });
  }
  // Many vouchers to one number can be a regular with a stack of rewards, or vouchers used for
  // someone else's bill: a number worth a look, not a cause (#403).
  const repeats = (metrics.memberRedeemRepeats ?? []).filter((r) => r.count >= MEMBER_REDEEM_REPEAT_AT);
  if (repeats.length > 0) {
    const count = repeats.reduce((sum, r) => sum + r.count, 0);
    const amount = repeats.reduce((sum, r) => sum + r.amount, 0);
    const list = repeats.map((r) => `${r.count} kali ke ${r.phone}${r.removed ? ` (${r.removed} dihapus lagi)` : ""}`).join(", ");
    reasons.push({
      signal: "member_redeem_repeat",
      points: FLAG_AT,
      value: count,
      amount,
      count,
      storeMedian: null,
      cashierMedian: null,
      text: `Voucher pelanggan dipakai di kasir berulang ke nomor yang sama: ${list}, total potongan ${formatIdr(amount)}.`,
      short: `voucher pelanggan berulang ${list}`,
    });
  }
  // A number earning on many orders, or a staff number earning at all, is worth a look, not a cause:
  // a regular back three times, or a cashier collecting strangers' points (#608, PM on #610).
  const earnings = metrics.numberEarnings ?? [];
  const pushEarning = (signal: "number_earn_repeat" | "staff_number_earn", rows: typeof earnings, text: (list: string) => string, short: (list: string) => string) => {
    if (rows.length === 0) return;
    const count = rows.reduce((sum, r) => sum + r.count, 0);
    const amount = rows.reduce((sum, r) => sum + r.amount, 0);
    const list = rows.map((r) => `${r.phone} (${r.count} pesanan)`).join(", ");
    reasons.push({ signal, points: FLAG_AT, value: count, amount, count, storeMedian: null, cashierMedian: null, text: text(list), short: short(list) });
  };
  pushEarning(
    "number_earn_repeat",
    earnings.filter((r) => r.count >= NUMBER_EARN_REPEAT_AT),
    (list) => `Nomor yang sama dapat poin atau stempel dari ${NUMBER_EARN_REPEAT_AT} pesanan atau lebih di shift ini, nomornya diisi kasir (bisa di shift lain): ${list}.`,
    (list) => `poin ke nomor yang sama ${list}`,
  );
  pushEarning(
    "staff_number_earn",
    earnings.filter((r) => r.staff),
    (list) => `Nomor HP staf atau nomor cabang dapat poin atau stempel dari pesanan kasir (nomornya bisa diisi di shift lain): ${list}.`,
    (list) => `poin ke nomor staf ${list}`,
  );
  // Replacing a guest's number moves the order's points and its struk: every one is worth a look (QA M1).
  const replaced = metrics.numberReplacements ?? [];
  if (replaced.length > 0) {
    const list = replaced.map((r) => `${r.orderNo} (${r.from} → ${r.to})`).join(", ");
    reasons.push({
      signal: "number_replaced",
      points: FLAG_AT,
      value: replaced.length,
      amount: 0,
      count: replaced.length,
      storeMedian: null,
      cashierMedian: null,
      text: `Nomor pelanggan di pesanan diganti kasir pada ${replaced.length} pesanan: ${list}.`,
      short: `nomor pesanan diganti ${replaced.length} kali`,
    });
  }
  const score = Math.min(100, reasons.reduce((sum, r) => sum + r.points, 0));
  return { score, flagged: score >= FLAG_AT, reasons };
}

export const LABELS = ["wajar", "perlu_dicek"] as const;
export type AnomalyLabel = (typeof LABELS)[number];
export const LABEL_TEXT: Record<AnomalyLabel, string> = { wajar: "Wajar", perlu_dicek: "Perlu dicek" };

export const RELAX_AFTER_WAJAR = 3;
export const LABEL_LOOKBACK_DAYS = 90;

/**
 * Signals a store's owner keeps calling normal: at least three "wajar" marks on flagged shifts that had
 * the signal, and at least twice as many as "perlu dicek". Those signals then need a bigger jump
 * (k = 3) before they flag again at that store.
 */
export function relaxedSignals(labelled: readonly { label: AnomalyLabel; signals: readonly Signal[] }[]): Set<Signal> {
  const relaxed = new Set<Signal>();
  for (const signal of SIGNALS) {
    const marks = labelled.filter((row) => row.signals.includes(signal));
    const wajar = marks.filter((row) => row.label === "wajar").length;
    const check = marks.length - wajar;
    if (wajar >= RELAX_AFTER_WAJAR && wajar >= 2 * check) relaxed.add(signal);
  }
  return relaxed;
}

/**
 * The shift page's count for its member-voucher rows (QA M4 on #607): uses, the number the reason
 * counts, with the removals said apart, never the rows (a use and its removal are two rows).
 */
export function memberRedeemCount(rows: readonly { action: "applied" | "removed" }[]): string {
  const uses = rows.filter((r) => r.action === "applied").length;
  const removed = rows.length - uses;
  return removed ? `${uses} kali dipakai, ${removed} dihapus lagi` : `${uses} kali dipakai`;
}
