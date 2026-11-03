import { describe, expect, it } from "vitest";
import { businessDaysBetween, classifyLevel2, paymentGroup, type SettlementLine } from "@/lib/recon/level2";
import { isReversedRange, REVERSED_RANGE_MESSAGE } from "@/lib/recon/range";

const line = (over: Partial<SettlementLine> = {}): SettlementLine => ({ id: "l1", kind: "payout_report", gross: 100000, fee: 700, net: 99300, settledOn: "2026-11-04", ...over });
const base = { amount: 100000, refunded: false, paidOn: "2026-11-02", today: "2026-11-05", lateDays: 3 };

describe("classifyLevel2", () => {
  it("cocok when gross equals the payment and the payout has a date", () => {
    expect(classifyLevel2({ ...base, lines: [line()] })).toMatchObject({ status: "cocok", reason: "sudah_dicairkan", actual: 100000, diff: 0, fee: 700, net: 99300, settledOn: "2026-11-04" });
  });
  it("shows a Rp 1 difference and says what was reported", () => {
    expect(classifyLevel2({ ...base, lines: [line({ gross: 99999, net: 99299 })] })).toMatchObject({ status: "selisih_jumlah", reason: "jumlah_beda", actual: 99999, diff: -1 });
  });
  it("flags net that is not gross minus fee, with no tolerance, and skips the check when the report has no fee", () => {
    expect(classifyLevel2({ ...base, lines: [line({ net: 99301 })] })).toMatchObject({ status: "selisih_jumlah", reason: "bersih_tidak_sama" });
    expect(classifyLevel2({ ...base, lines: [line({ fee: null, net: 99000 })] })).toMatchObject({ status: "cocok", fee: null });
  });
  it("flags two different lines of one report as recorded twice, but not one line in each report", () => {
    expect(classifyLevel2({ ...base, lines: [line(), line({ id: "l2", net: 99200 })] })).toMatchObject({ status: "selisih_jumlah", reason: "tercatat_dua_kali" });
    expect(classifyLevel2({ ...base, lines: [line(), line({ id: "l2", kind: "transaction_report" })] }).status).toBe("cocok");
  });
  it("waits until the late limit in business days, then says belum dicairkan; weekends do not count", () => {
    // Paid Mon 2 Nov: Tue, Wed, Thu are days 1 to 3; Fri 6 Nov is the 4th.
    expect(classifyLevel2({ ...base, today: "2026-11-05", lines: [] })).toMatchObject({ status: "menunggu", reason: "belum_ada_di_laporan", actual: null, diff: 0, fee: null });
    expect(classifyLevel2({ ...base, today: "2026-11-06", lines: [] }).status).toBe("belum_dicairkan");
    expect(classifyLevel2({ ...base, paidOn: "2026-11-06", today: "2026-11-09", lines: [] }).status).toBe("menunggu");
    expect(classifyLevel2({ ...base, today: "2026-11-06", lateDays: 5, lines: [] }).status).toBe("menunggu");
  });
  it("a line without a settlement date is not a payout", () => {
    expect(classifyLevel2({ ...base, today: "2026-11-09", lines: [line({ settledOn: null })] })).toMatchObject({ status: "belum_dicairkan", reason: "belum_ada_tanggal_cair" });
    expect(classifyLevel2({ ...base, lines: [line({ settledOn: null })] }).status).toBe("menunggu");
  });
  it("a refunded payment is not judged on its payout", () => {
    expect(classifyLevel2({ ...base, refunded: true, today: "2026-12-01", lines: [] }).status).toBe("refund_chargeback");
  });
});

describe("helpers", () => {
  it("counts weekdays after the start date", () => {
    expect(businessDaysBetween("2026-11-02", "2026-11-02")).toBe(0);
    expect(businessDaysBetween("2026-11-06", "2026-11-09")).toBe(1);
    expect(businessDaysBetween("2026-11-02", "2026-11-16")).toBe(10);
  });
  it("groups methods, QRIS when the report does not say", () => {
    expect(paymentGroup(null)).toBe("qris");
    expect(paymentGroup("qris")).toBe("qris");
    expect(paymentGroup("gopay")).toBe("ewallet");
    expect(paymentGroup("bank_transfer")).toBe("va");
    expect(paymentGroup("credit_card")).toBe("card");
  });
  it("tells a reversed range from a good one (T-REK-41)", () => {
    expect(isReversedRange("2026-11-05", "2026-11-02")).toBe(true);
    expect(isReversedRange("2026-11-02", "2026-11-05")).toBe(false);
    expect(isReversedRange("2026-11-02", "2026-11-02")).toBe(false);
    expect(isReversedRange(null, "2026-11-02")).toBe(false);
    expect(isReversedRange("nonsense", "2026-11-02")).toBe(false);
    expect(REVERSED_RANGE_MESSAGE).toContain("lebih akhir");
  });
});
