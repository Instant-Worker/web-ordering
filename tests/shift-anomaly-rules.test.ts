import { describe, expect, it } from "vitest";
import {
  APPROVED_DISCOUNT_WEIGHT_PERCENT,
  EVENT_SIGNALS,
  MEMBER_REDEEM_REPEAT_AT,
  memberRedeemCount,
  DEFAULT_THRESHOLDS,
  FLAG_AT,
  POINTS,
  formatThreshold,
  fence,
  formatBasisPoints,
  quartiles,
  relaxedSignals,
  NUMBER_EARN_REPEAT_AT,
  RULES_VERSION,
  scoreShift,
  SIGNALS,
  signalValue,
  THRESHOLD_SIGNALS,
  weightedDiscount,
  type Baselines,
  type ShiftMetrics,
  type Signal,
} from "@/lib/anomaly/rules";

/** A small seeded generator, so "six weeks of a café" is the same on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * Six weeks, two shifts a day, five cashiers at one store: sales of Rp 2,5-4,5 juta a shift, a void
 * after printing now and then (one dish, Rp 28.000-48.000), a manual discount on some shifts, and a
 * drawer that is usually exact or off by small change.
 */
function normalShifts(seed: number, count = 84): { cashier: number; metrics: ShiftMetrics }[] {
  const next = rng(seed);
  const pick = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const shifts = [];
  for (let i = 0; i < count; i += 1) {
    const rungUp = pick(25, 45) * 100_000;
    const voids = next() < 0.3 ? 1 : 0;
    const discounts = next() < 0.4 ? pick(1, 2) : 0;
    const roll = next();
    shifts.push({
      cashier: i % 5,
      metrics: {
        rungUp,
        subtotal: rungUp - voids * 35_000,
        voidAfterPrintCount: voids,
        voidAfterPrintValue: voids * pick(28, 48) * 1000,
        manualDiscountCount: discounts,
        manualDiscountValue: discounts * pick(5, 30) * 1000,
        cashDifference: roll < 0.7 ? 0 : (next() < 0.5 ? -1 : 1) * pick(1, 4) * 500,
      },
    });
  }
  return shifts;
}

function baselinesFrom(history: { cashier: number; metrics: ShiftMetrics }[], cashier: number): Baselines {
  const out = {} as Baselines;
  for (const signal of SIGNALS) {
    const values = (rows: typeof history) => rows.map((r) => signalValue(signal, r.metrics)).filter((v): v is number => v !== null);
    out[signal] = { store: values(history), cashier: values(history.filter((r) => r.cashier === cashier)) };
  }
  return out;
}

const quiet: ShiftMetrics = {
  rungUp: 3_200_000,
  subtotal: 3_200_000,
  voidAfterPrintCount: 0,
  voidAfterPrintValue: 0,
  manualDiscountCount: 0,
  manualDiscountValue: 0,
  cashDifference: 0,
};

describe("statistics", () => {
  it("takes nearest-rank quartiles, so they are always integers from the data", () => {
    expect(quartiles([])).toBeNull();
    expect(quartiles([7])).toEqual({ n: 1, q1: 7, median: 7, q3: 7 });
    expect(quartiles([5, 1, 4, 2, 3, 8, 7, 6])).toEqual({ n: 8, q1: 2, median: 4, q3: 6 });
  });

  it("puts the fence at Q3 + k × IQR with a floor on the IQR", () => {
    const q = { n: 8, q1: 2, median: 4, q3: 6 };
    expect(fence(q, 1.5, 0)).toBe(12);
    expect(fence(q, 1.5, 10)).toBe(21);
    expect(fence({ n: 8, q1: 0, median: 0, q3: 0 }, 1.5, 100)).toBe(150);
  });

  it("judges voids and discounts as basis points of the shift and the drawer in rupiah", () => {
    const m = { ...quiet, voidAfterPrintValue: 128_000, voidAfterPrintCount: 4, manualDiscountValue: 96_000, cashDifference: -75_000 };
    expect(signalValue("void_after_print", m)).toBe(400);
    expect(signalValue("manual_discount", m)).toBe(300);
    expect(signalValue("cash_difference", m)).toBe(75_000);
    expect(signalValue("cash_difference", { ...m, cashDifference: null })).toBeNull();
    expect(signalValue("void_after_print", { ...m, rungUp: 0 })).toBe(0);
    expect(formatBasisPoints(410)).toBe("4,1%");
    expect(formatBasisPoints(5)).toBe("0,1%");
    expect(formatBasisPoints(1234)).toBe("12,3%");
    expect(formatBasisPoints(-410)).toBe("-4,1%");
    expect(formatBasisPoints(-4)).toBe("0,0%");
  });
});

describe("scoring a shift against six weeks of normal shifts", () => {
  const history = normalShifts(152);

  it("flags none of the normal shifts themselves (leave-one-out)", () => {
    const flagged = history.filter((shift, i) => {
      const others = history.filter((_, j) => j !== i);
      return scoreShift(shift.metrics, baselinesFrom(others, shift.cashier)).flagged;
    });
    expect(flagged.length).toBeLessThanOrEqual(2);
  });

  it("flags six dishes voided after printing, with the numbers in neutral words", () => {
    const shift = { ...quiet, voidAfterPrintCount: 6, voidAfterPrintValue: 228_000 };
    const result = scoreShift(shift, baselinesFrom(history, 2));
    expect(result.flagged).toBe(true);
    const reason = result.reasons.find((r) => r.signal === "void_after_print")!;
    expect(reason.points).toBeGreaterThanOrEqual(FLAG_AT);
    expect(reason.text).toContain("6 item dibatalkan setelah sampai di dapur atau tercetak: Rp228.000, 7,1% dari nilai pesanan shift.");
    expect(reason.text).toMatch(/Biasanya \(median 28 hari\) 0,0% di cabang ini dan 0,0% untuk kasir ini\./);
    expect(reason.short).toBe("item batal 7,1% (biasanya 0,0%)");
    for (const r of result.reasons) expect(r.text).not.toMatch(/curang|mencuri|pelaku|salah kasir/i);
  });

  it("flags a cash shortage far outside the store's usual small change", () => {
    const result = scoreShift({ ...quiet, cashDifference: -85_000 }, baselinesFrom(history, 0));
    const reason = result.reasons.find((r) => r.signal === "cash_difference")!;
    expect(reason.points).toBe(30 + 10 + 20);
    expect(reason.text).toMatch(/^Selisih kas kurang Rp85\.000 saat tutup shift\./);
    expect(result.score).toBe(60);
  });

  it("says nothing below the floor, however unusual the rate", () => {
    const result = scoreShift({ ...quiet, rungUp: 200_000, subtotal: 200_000, voidAfterPrintCount: 1, voidAfterPrintValue: 24_000, cashDifference: -9_500 }, baselinesFrom(history, 1));
    expect(result).toEqual({ score: 0, flagged: false, reasons: [] });
  });

  it("does not flag a cashier who is only above their own habit (20 points)", () => {
    // Cashier 4 never discounts; the store does, often.
    const store = normalShifts(7).map((s) => ({ ...s, metrics: { ...s.metrics, manualDiscountValue: s.cashier === 4 ? 0 : 150_000, manualDiscountCount: s.cashier === 4 ? 0 : 3 } }));
    const result = scoreShift({ ...quiet, manualDiscountCount: 3, manualDiscountValue: 170_000 }, baselinesFrom(store, 4));
    expect(result.reasons.map((r) => [r.signal, r.points])).toEqual([["manual_discount", 20]]);
    expect(result.flagged).toBe(false);
  });

  it("is deterministic: the same input gives the same score and words", () => {
    const shift = { ...quiet, voidAfterPrintCount: 6, voidAfterPrintValue: 300_000, manualDiscountCount: 4, manualDiscountValue: 180_000, cashDifference: 40_000 };
    const a = scoreShift(shift, baselinesFrom(history, 3));
    const b = scoreShift(shift, baselinesFrom([...history].reverse(), 3));
    expect(a).toEqual(b);
    expect(a.score).toBe(100);
    expect(a.reasons.map((r) => r.signal)).toEqual(["void_after_print", "manual_discount", "cash_difference"]);
  });
});

describe("the owner's warning thresholds", () => {
  const history = normalShifts(152);

  it("says nothing below a threshold the owner raised, and the same shift flags at the default", () => {
    const shift = { ...quiet, cashDifference: -85_000 };
    expect(scoreShift(shift, baselinesFrom(history, 0)).flagged).toBe(true);
    expect(scoreShift(shift, baselinesFrom(history, 0), new Set(), { ...DEFAULT_THRESHOLDS, cash_difference: 100_000 })).toEqual({ score: 0, flagged: false, reasons: [] });
  });

  it("counts voided dishes for the void threshold, not rupiah", () => {
    const shift = { ...quiet, voidAfterPrintCount: 6, voidAfterPrintValue: 228_000 };
    expect(scoreShift(shift, baselinesFrom(history, 2), new Set(), { ...DEFAULT_THRESHOLDS, void_after_print: 6 }).flagged).toBe(true);
    // Rp228.000 is over the large amount (Rp150.000), so it is judged under any item threshold (#191);
    // the same six dishes worth Rp140.000 are not.
    expect(scoreShift(shift, baselinesFrom(history, 2), new Set(), { ...DEFAULT_THRESHOLDS, void_after_print: 7 }).flagged).toBe(true);
    const smaller = { ...shift, rungUp: 2_000_000, voidAfterPrintValue: 140_000 };
    expect(scoreShift(smaller, baselinesFrom(history, 2), new Set(), { ...DEFAULT_THRESHOLDS, void_after_print: 6 }).flagged).toBe(true);
    expect(scoreShift(smaller, baselinesFrom(history, 2), new Set(), { ...DEFAULT_THRESHOLDS, void_after_print: 7 }).flagged).toBe(false);
    expect(formatThreshold("void_after_print", 2)).toBe("2 item per shift");
    expect(formatThreshold("cash_difference", 20_000)).toBe("Rp20.000");
  });
});

describe("a store without history", () => {
  const empty: Baselines = {
    void_after_print: { store: [], cashier: [] },
    manual_discount: { store: [], cashier: [] },
    cash_difference: { store: [], cashier: [] },
    void_in_window: { store: [], cashier: [] },
  };

  it("flags only large amounts, and says the history is too short", () => {
    const small = scoreShift({ ...quiet, cashDifference: -45_000 }, empty);
    expect(small.flagged).toBe(false);
    const large = scoreShift({ ...quiet, cashDifference: -60_000 }, empty);
    expect(large.flagged).toBe(true);
    expect(large.reasons[0].text).toContain("Riwayat 28 hari belum cukup untuk dibandingkan; jumlahnya di atas Rp50.000.");
  });
});

describe("owner labels", () => {
  const w = (signals: Signal[]) => ({ label: "wajar" as const, signals });
  const c = (signals: Signal[]) => ({ label: "perlu_dicek" as const, signals });

  it("relaxes a signal after three 'wajar' marks that outnumber 'perlu dicek' two to one", () => {
    expect(relaxedSignals([w(["manual_discount"]), w(["manual_discount"])])).toEqual(new Set());
    expect(relaxedSignals([w(["manual_discount"]), w(["manual_discount", "cash_difference"]), w(["manual_discount"])])).toEqual(new Set(["manual_discount"]));
    expect(relaxedSignals([w(["manual_discount"]), w(["manual_discount"]), w(["manual_discount"]), c(["manual_discount"]), c(["manual_discount"])])).toEqual(new Set());
  });

  it("needs a bigger jump before a relaxed signal flags again", () => {
    const history = normalShifts(99);
    const shift = { ...quiet, manualDiscountCount: 3, manualDiscountValue: 200_000 };
    expect(scoreShift(shift, baselinesFrom(history, 1)).flagged).toBe(true);
    expect(scoreShift(shift, baselinesFrom(history, 1), new Set(["manual_discount"])).flagged).toBe(false);
    const larger = { ...quiet, manualDiscountCount: 6, manualDiscountValue: 400_000 };
    expect(scoreShift(larger, baselinesFrom(history, 1), new Set(["manual_discount"])).flagged).toBe(true);
  });
});

describe("#191: voids counted in portions, large voids judged under the item threshold", () => {
  const none: Baselines = { void_after_print: { store: [], cashier: [] }, manual_discount: { store: [], cashier: [] }, cash_difference: { store: [], cashier: [] }, void_in_window: { store: [], cashier: [] } };

  it("flags QA's 8× Nasi Goreng voided after the ticket at a store without history", () => {
    const result = scoreShift({ ...quiet, rungUp: 396_000, subtotal: 220_000, voidAfterPrintCount: 8, voidAfterPrintValue: 176_000, cashDifference: -30_000 }, none);
    expect(result.flagged).toBe(true);
    expect(result.reasons.map((r) => r.signal)).toEqual(["void_after_print"]);
  });

  it("judges one void of a large amount even under the item threshold, and stays quiet on a small one", () => {
    const one = { ...quiet, rungUp: 800_000, subtotal: 600_000, voidAfterPrintCount: 1, voidAfterPrintValue: 200_000 };
    expect(scoreShift(one, none).reasons.map((r) => r.signal)).toEqual(["void_after_print"]);
    expect(scoreShift({ ...one, voidAfterPrintValue: 40_000 }, none).reasons).toEqual([]);
  });
});

describe("manual discounts a manager approved (#158 hook)", () => {
  it("still count, at half their rupiah", () => {
    const m = { ...quiet, manualDiscountCount: 2, manualDiscountValue: 160_000, manualDiscountApprovedValue: 100_000 };
    expect(weightedDiscount(m)).toBe(110_000);
    expect(weightedDiscount({ ...m, manualDiscountApprovedValue: undefined })).toBe(160_000);
    expect(signalValue("manual_discount", m)).toBe(Math.round((110_000 * 10_000) / 3_200_000));
    expect(APPROVED_DISCOUNT_WEIGHT_PERCENT).toBe(50);
  });

  it("names the approved part in the reason", () => {
    const none: Baselines = { void_after_print: { store: [], cashier: [] }, manual_discount: { store: [], cashier: [] }, cash_difference: { store: [], cashier: [] }, void_in_window: { store: [], cashier: [] } };
    const m = { ...quiet, subtotal: 400_000, manualDiscountCount: 2, manualDiscountValue: 400_000, manualDiscountApprovedValue: 100_000 };
    const reason = scoreShift(m, none).reasons.find((r) => r.signal === "manual_discount")!;
    expect(reason.text).toContain("Rp100.000 disetujui manajer, dihitung 50%");
    expect(reason.amount).toBe(350_000);
  });
});

describe("voids in the 2-minute correction window (#301)", () => {
  // The store's other cashiers fix a slip or two on most shifts: 0-2 dishes of Rp28.000-48.000.
  const next = rng(301);
  const pick = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const history = normalShifts(1).map((row) => {
    const fixes = pick(0, 2);
    return { ...row, metrics: { ...row.metrics, voidInWindowCount: fixes, voidInWindowValue: fixes * pick(28, 48) * 1000 } };
  });
  // Cashier 2's own history is left out: the window is judged against the other cashiers only.
  const others: Baselines = { ...baselinesFrom(history, 2), void_in_window: { store: baselinesFrom(history.filter((r) => r.cashier !== 2), 2).void_in_window.store, cashier: [] } };
  const withFixes = (count: number, each = 38_000) => ({ ...quiet, voidInWindowCount: count, voidInWindowValue: count * each });

  it("does not raise the score for slips fixed as often as the other cashiers fix theirs", () => {
    const usual = scoreShift(withFixes(3), others);
    expect(usual.reasons).toEqual([]);
    expect(usual.score).toBe(scoreShift(quiet, others).score);
    // Not even against a cashier's own quiet history: there is no own-habit rule for this signal.
    expect(scoreShift(withFixes(4), { ...others, void_in_window: { store: others.void_in_window.store, cashier: [0, 0, 0, 0, 0, 0] } }).reasons).toEqual([]);
    // Nor at a store without other cashiers' shifts, however much it is.
    const alone = { ...others, void_in_window: { store: [], cashier: [] } };
    expect(scoreShift(withFixes(20, 48_000), alone).reasons).toEqual([]);
  });

  it("adds a little to the score when a cashier's slips are far above the other cashiers'", () => {
    const outlier = withFixes(12, 45_000);
    const result = scoreShift(outlier, others);
    const reason = result.reasons.find((r) => r.signal === "void_in_window")!;
    expect(reason).toMatchObject({ points: POINTS.inWindow, count: 12, amount: 540_000, cashierMedian: null });
    expect(reason.text).toMatch(/^12 item dibatalkan dalam masa koreksi 2 menit, tanpa PIN: Rp540\.000, 16,9% dari nilai pesanan shift\. Biasanya \(median 28 hari\) \d+,\d% untuk kasir lain di cabang ini\.$/);
    // Lighter than a void after the kitchen: on its own it does not flag the shift.
    expect(POINTS.inWindow).toBeLessThan(POINTS.store);
    expect(result).toMatchObject({ score: POINTS.inWindow, flagged: false });
    // With a cash shortage that alone flags, it raises the score.
    const short = { ...outlier, cashDifference: -75_000 };
    expect(scoreShift(short, others).score).toBe(scoreShift({ ...short, voidInWindowCount: 0, voidInWindowValue: 0 }, others).score + POINTS.inWindow);
    // Fixes never count as voids after the kitchen.
    expect(signalValue("void_after_print", outlier)).toBe(0);
  });

  it("is not a threshold the owner sets in Studio", () => {
    expect(THRESHOLD_SIGNALS).not.toContain("void_in_window");
  });
});

describe("a member voucher used twice (#145, PM decision 18 Oct 2026)", () => {
  const none: Baselines = { void_after_print: { store: [], cashier: [] }, manual_discount: { store: [], cashier: [] }, cash_difference: { store: [], cashier: [] }, void_in_window: { store: [], cashier: [] } };
  const history = normalShifts(145);

  it("always flags the shift, with or without history, and names the numbers", () => {
    const m = { ...quiet, voucherDoubleUseCount: 1, voucherDoubleUseValue: 10_000 };
    for (const baselines of [none, baselinesFrom(history, 0)]) {
      const result = scoreShift(m, baselines);
      expect(result.flagged).toBe(true);
      const reason = result.reasons.find((r) => r.signal === "voucher_double_use")!;
      expect(reason).toMatchObject({ points: FLAG_AT, amount: 10_000, count: 1 });
      expect(reason.text).toBe("Voucher terpakai ganda pada 1 pesanan: potongan Rp10.000 diberikan lagi setelah vouchernya dipakai pesanan lain.");
      expect(reason.short).toBe("voucher terpakai ganda Rp10.000");
    }
  });

  it("says nothing without one, also on rows scored before the metric existed", () => {
    expect(scoreShift(quiet, none).reasons).toEqual([]);
    expect(scoreShift({ ...quiet, voucherDoubleUseCount: 0, voucherDoubleUseValue: 0 }, none).reasons).toEqual([]);
  });

  it("counts next to the correction-window voids on the same shift (rules 5)", () => {
    const both = { ...quiet, voucherDoubleUseCount: 1, voucherDoubleUseValue: 10_000, voidInWindowCount: 12, voidInWindowValue: 540_000 };
    const others: Baselines = { ...none, void_in_window: { store: Array.from({ length: 20 }, () => 0), cashier: [] } };
    const result = scoreShift(both, others);
    expect(result.reasons.map((r) => r.signal).sort()).toEqual(["void_in_window", "voucher_double_use"]);
    expect(result).toMatchObject({ score: FLAG_AT + POINTS.inWindow, flagged: true });
    // 6 added member vouchers repeated to one number (#403), 7 numbers the cashier gave to earning orders
    // (#608), 8 numbers the cashier replaced (QA M1 on #610).
    expect(RULES_VERSION).toBe(8);
  });

  it("is not a threshold the owner sets", () => {
    expect(SIGNALS).not.toContain("voucher_double_use");
    expect(THRESHOLD_SIGNALS).not.toContain("voucher_double_use");
  });
});

describe("member vouchers used at the till for one number (#403, ADR-077)", () => {
  const none: Baselines = { void_after_print: { store: [], cashier: [] }, manual_discount: { store: [], cashier: [] }, cash_difference: { store: [], cashier: [] }, void_in_window: { store: [], cashier: [] } };
  const cases: { name: string; repeats: ShiftMetrics["memberRedeemRepeats"]; flagged: boolean; text?: string }[] = [
    { name: "rows scored before rules 6", repeats: undefined, flagged: false },
    { name: "no member vouchers", repeats: [], flagged: false },
    { name: "two to one number: under the line", repeats: [{ phone: "+62 812-****-7890", count: 2, amount: 20_000 }], flagged: false },
    {
      name: "three to one number",
      repeats: [{ phone: "+62 812-****-7890", count: 3, amount: 30_000 }],
      flagged: true,
      text: "Voucher pelanggan dipakai di kasir berulang ke nomor yang sama: 3 kali ke +62 812-****-7890, total potongan Rp30.000.",
    },
    {
      name: "use, remove, use, use: three uses with one removed still flags",
      repeats: [{ phone: "+62 812-****-7890", count: 3, removed: 1, amount: 20_000 }],
      flagged: true,
      text: "Voucher pelanggan dipakai di kasir berulang ke nomor yang sama: 3 kali ke +62 812-****-7890 (1 dihapus lagi), total potongan Rp20.000.",
    },
    { name: "use, remove, use: two uses stay under the line", repeats: [{ phone: "+62 812-****-7890", count: 2, removed: 1, amount: 10_000 }], flagged: false },
    {
      name: "two numbers over the line, one under",
      repeats: [
        { phone: "+62 812-****-7890", count: 4, amount: 40_000 },
        { phone: "+62 813-****-1111", count: 3, amount: 15_000 },
        { phone: "+62 814-****-2222", count: 1, amount: 5_000 },
      ],
      flagged: true,
      text: "Voucher pelanggan dipakai di kasir berulang ke nomor yang sama: 4 kali ke +62 812-****-7890, 3 kali ke +62 813-****-1111, total potongan Rp55.000.",
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const result = scoreShift({ ...quiet, memberRedeemRepeats: c.repeats }, none);
      const reason = result.reasons.find((r) => r.signal === "member_redeem_repeat");
      expect(result.flagged).toBe(c.flagged);
      if (!c.text) return expect(reason).toBeUndefined();
      expect(reason).toMatchObject({ points: FLAG_AT });
      expect(reason!.text).toBe(c.text);
    });
  }

  // M4 on #607: the shift page's title counts what the reason counts (uses), with removals said apart.
  const titles: { rows: ("applied" | "removed")[]; title: string }[] = [
    { rows: ["applied", "applied", "applied"], title: "3 kali dipakai" },
    { rows: ["applied", "removed", "applied", "applied", "removed", "applied"], title: "4 kali dipakai, 2 dihapus lagi" },
  ];
  for (const t of titles) {
    it(`titles ${t.rows.join(", ")} as "${t.title}"`, () => {
      expect(memberRedeemCount(t.rows.map((action) => ({ action })))).toBe(t.title);
    });
  }

  it("is an event signal at 3, not a threshold the owner sets", () => {
    expect(MEMBER_REDEEM_REPEAT_AT).toBe(3);
    expect(EVENT_SIGNALS).toContain("member_redeem_repeat");
    expect(SIGNALS).not.toContain("member_redeem_repeat");
    expect(THRESHOLD_SIGNALS).not.toContain("member_redeem_repeat");
  });
});

describe("numbers the cashier gave to earning orders (#608, PM on #610)", () => {
  const none: Baselines = { void_after_print: { store: [], cashier: [] }, manual_discount: { store: [], cashier: [] }, cash_difference: { store: [], cashier: [] }, void_in_window: { store: [], cashier: [] } };
  const cases: { name: string; earnings: ShiftMetrics["numberEarnings"]; signals: string[]; text?: Record<string, string> }[] = [
    { name: "rows scored before rules 7", earnings: undefined, signals: [] },
    { name: "two orders to one number: under the line", earnings: [{ phone: "+62 812-****-7890", count: 2, amount: 60_000, staff: false }], signals: [] },
    {
      name: "three orders to one number flag it",
      earnings: [{ phone: "+62 812-****-7890", count: 3, amount: 90_000, staff: false }],
      signals: ["number_earn_repeat"],
      text: { number_earn_repeat: "Nomor yang sama dapat poin atau stempel dari 3 pesanan atau lebih di shift ini, nomornya diisi kasir (bisa di shift lain): +62 812-****-7890 (3 pesanan)." },
    },
    {
      name: "one order to a staff number flags it",
      earnings: [{ phone: "+62 813-****-1111", count: 1, amount: 30_000, staff: true }],
      signals: ["staff_number_earn"],
      text: { staff_number_earn: "Nomor HP staf atau nomor cabang dapat poin atau stempel dari pesanan kasir (nomornya bisa diisi di shift lain): +62 813-****-1111 (1 pesanan)." },
    },
    {
      name: "a staff number on three orders is both",
      earnings: [{ phone: "+62 813-****-1111", count: 3, amount: 90_000, staff: true }],
      signals: ["number_earn_repeat", "staff_number_earn"],
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const result = scoreShift({ ...quiet, numberEarnings: c.earnings }, none);
      const found = result.reasons.filter((r) => r.signal === "number_earn_repeat" || r.signal === "staff_number_earn");
      expect(found.map((r) => r.signal)).toEqual(c.signals);
      expect(result.flagged).toBe(c.signals.length > 0);
      for (const r of found) expect(r.points).toBe(FLAG_AT);
      for (const [signal, text] of Object.entries(c.text ?? {})) expect(found.find((r) => r.signal === signal)!.text).toBe(text);
    });
  }

  it("is an event signal at 3 (a PM assumption), not a threshold the owner sets", () => {
    expect(NUMBER_EARN_REPEAT_AT).toBe(3);
    expect(EVENT_SIGNALS).toEqual(expect.arrayContaining(["number_earn_repeat", "staff_number_earn"]));
    expect(SIGNALS).not.toContain("number_earn_repeat");
    expect(THRESHOLD_SIGNALS).not.toContain("staff_number_earn");
  });
});

describe("numbers the cashier replaced on an order (QA M1 on #610)", () => {
  const none: Baselines = { void_after_print: { store: [], cashier: [] }, manual_discount: { store: [], cashier: [] }, cash_difference: { store: [], cashier: [] }, void_in_window: { store: [], cashier: [] } };
  const cases: { name: string; replaced: ShiftMetrics["numberReplacements"]; text: string | null }[] = [
    { name: "rows scored before rules 8", replaced: undefined, text: null },
    { name: "none replaced", replaced: [], text: null },
    {
      name: "one replacement is enough to flag",
      replaced: [{ orderNo: "A011", from: "+62 812-****-7514", to: "+62 812-****-9526" }],
      text: "Nomor pelanggan di pesanan diganti kasir pada 1 pesanan: A011 (+62 812-****-7514 → +62 812-****-9526).",
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const result = scoreShift({ ...quiet, numberReplacements: c.replaced }, none);
      const reason = result.reasons.find((r) => r.signal === "number_replaced");
      expect(result.flagged).toBe(c.text !== null);
      if (c.text === null) return expect(reason).toBeUndefined();
      expect(reason).toMatchObject({ points: FLAG_AT, text: c.text });
    });
  }

  it("is an event signal, not a threshold the owner sets", () => {
    expect(EVENT_SIGNALS).toContain("number_replaced");
    expect(THRESHOLD_SIGNALS).not.toContain("number_replaced");
  });
});
