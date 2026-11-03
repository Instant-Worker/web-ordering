import { describe, expect, it } from "vitest";
import { classifyLevel1, sortByAttention, type NotificationFacts } from "@/lib/recon/level1";

const settlement = (gross: number | null, extra: Partial<NotificationFacts> = {}): NotificationFacts => ({ status: "settlement", fraud: null, gross, ...extra });
const pending = (gross: number): NotificationFacts => ({ status: "pending", fraud: null, gross });

describe("level 1: payment against the stored Midtrans notifications", () => {
  it("is cocok when a paid notification has the payment's amount", () => {
    expect(classifyLevel1({ amount: 45000, refunded: false, statusChecked: false, notifications: [pending(45000), settlement(45000)] })).toMatchObject({
      status: "cocok",
      reason: "sesuai",
      expected: 45000,
      actual: 45000,
      diff: 0,
    });
  });

  it("treats capture as paid only when fraud accepted it", () => {
    expect(classifyLevel1({ amount: 10000, refunded: false, statusChecked: false, notifications: [{ status: "capture", fraud: "accept", gross: 10000 }] }).status).toBe("cocok");
    expect(classifyLevel1({ amount: 10000, refunded: false, statusChecked: false, notifications: [{ status: "capture", fraud: "challenge", gross: 10000 }] })).toMatchObject({
      status: "perlu_dicek",
      reason: "tanpa_bukti",
    });
  });

  it("shows a difference of Rp 1 (R-REK-01), signed from what Midtrans recorded", () => {
    expect(classifyLevel1({ amount: 55000, refunded: false, statusChecked: false, notifications: [settlement(55500)] })).toMatchObject({
      status: "selisih_jumlah",
      reason: "jumlah_beda",
      actual: 55500,
      diff: 500,
    });
    expect(classifyLevel1({ amount: 21846, refunded: false, statusChecked: false, notifications: [settlement(21845)] })).toMatchObject({ status: "selisih_jumlah", diff: -1 });
  });

  it("flags a paid payment with no paid notification as perlu dicek, never as cocok", () => {
    expect(classifyLevel1({ amount: 41000, refunded: false, statusChecked: false, notifications: [] })).toMatchObject({ status: "perlu_dicek", reason: "tanpa_bukti", actual: null, diff: 0 });
    expect(classifyLevel1({ amount: 41000, refunded: false, statusChecked: false, notifications: [pending(41000)] }).status).toBe("perlu_dicek");
  });

  it("is cocok when only a server status check confirmed the payment, and says so", () => {
    expect(classifyLevel1({ amount: 41000, refunded: false, statusChecked: true, notifications: [] })).toMatchObject({ status: "cocok", reason: "cek_status", actual: null, diff: 0 });
    expect(classifyLevel1({ amount: 41000, refunded: false, statusChecked: true, notifications: [pending(41000)] }).reason).toBe("cek_status");
    // A stored paid notification is the stronger evidence and decides, even for a differing amount.
    expect(classifyLevel1({ amount: 41000, refunded: false, statusChecked: true, notifications: [settlement(41500)] }).status).toBe("selisih_jumlah");
    expect(classifyLevel1({ amount: 41000, refunded: false, statusChecked: true, notifications: [settlement(41000)] }).reason).toBe("sesuai");
    // A refund still wins over a status check.
    expect(classifyLevel1({ amount: 41000, refunded: true, statusChecked: true, notifications: [] }).status).toBe("refund_chargeback");
  });

  it("flags an amount that could not be read", () => {
    expect(classifyLevel1({ amount: 41000, refunded: false, statusChecked: false, notifications: [settlement(null)] })).toMatchObject({ status: "perlu_dicek", reason: "jumlah_tidak_terbaca" });
  });

  it("is refund_chargeback for a succeeded refund or a refund/chargeback notification, before anything else", () => {
    expect(classifyLevel1({ amount: 35000, refunded: true, statusChecked: false, notifications: [settlement(35000)] })).toMatchObject({ status: "refund_chargeback", reason: "refund_berhasil" });
    expect(classifyLevel1({ amount: 35000, refunded: false, statusChecked: false, notifications: [settlement(35000), { status: "partial_refund", fraud: null, gross: 35000 }] })).toMatchObject({
      status: "refund_chargeback",
      reason: "status_refund_midtrans",
    });
    expect(classifyLevel1({ amount: 35000, refunded: false, statusChecked: false, notifications: [{ status: "chargeback", fraud: null, gross: 35000 }] }).status).toBe("refund_chargeback");
    expect(classifyLevel1({ amount: 35000, refunded: true, statusChecked: false, notifications: [] }).status).toBe("refund_chargeback");
  });

  it("uses the amount of the paid notification, not the pending one", () => {
    expect(classifyLevel1({ amount: 30000, refunded: false, statusChecked: false, notifications: [pending(99999), settlement(30000)] }).status).toBe("cocok");
  });

  it("orders attention: selisih first, cocok last", () => {
    const rows = (["cocok", "refund_chargeback", "perlu_dicek", "selisih_jumlah"] as const).map((status) => ({ status }));
    expect(sortByAttention(rows).map((r) => r.status)).toEqual(["selisih_jumlah", "perlu_dicek", "refund_chargeback", "cocok"]);
  });
});
