import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { PayPaymentProvider } = await import("@/server/payments/pay/client");
const { methodLabel, noteProblem, parseRefundAmount, parseRange, parseStatusFilter, rangeStart, refundable, statusChip, withDeadline } = await import("@/server/payments/pay/history");
type PayHttpRequest = import("@/server/payments/pay/client").PayHttpRequest;

/* PAY-07 D2: what Studio's payment history and manual refund queue read from Pay and how they label it. */

const MERCHANT = "00000000-0000-7000-8000-0000000000a1";
const fake = (answer: unknown = { data: [], next_cursor: null }) => {
  const calls: PayHttpRequest[] = [];
  const transport = async (req: PayHttpRequest) => {
    calls.push(req);
    return req.url.endsWith("/auth/token") ? { status: 200, body: { access_token: "t", expires_in: 600 } } : { status: 200, body: answer };
  };
  return { calls, pay: new PayPaymentProvider({ baseUrl: "https://pay.test/v1", clientId: "c", clientSecret: "s" }, MERCHANT, transport) };
};

describe("history helpers", () => {
  it("falls back to the 7 day range and to all statuses on a value it does not know", () => {
    expect(parseRange("30d")).toBe("30d");
    expect(parseRange("nonsense")).toBe("7d");
    expect(parseStatusFilter("paid")).toBe("paid");
    expect(parseStatusFilter("drop table")).toBe("");
    expect(rangeStart("24h", 1_000_000_000).getTime()).toBe(1_000_000_000 - 86_400_000);
  });

  it("shows four chips, each with its text", () => {
    expect(statusChip("paid").label).toBe("Berhasil");
    expect(statusChip("pending").label).toBe("Menunggu");
    expect(statusChip("partially_refunded")).toEqual({ label: "Dikembalikan sebagian", tone: "back" });
    for (const s of ["failed", "expired", "cancelled"]) expect(statusChip(s)).toEqual({ label: "Gagal", tone: "fail" });
    expect(methodLabel("qris")).toBe("QRIS");
  });

  it("lets a refund return only what was taken and is not already going back", () => {
    expect(refundable(84_000, [])).toBe(84_000);
    expect(refundable(84_000, [{ amount: 30_000, status: "succeeded" }, { amount: 4_000, status: "pending_manual" }, { amount: 50_000, status: "failed" }])).toBe(50_000);
    expect(refundable(10_000, [{ amount: 10_000, status: "pending" }])).toBe(0);
  });

  it("keeps account and phone numbers out of the transfer note", () => {
    expect(noteProblem("Ref BCA 8812")).toBeNull();
    expect(noteProblem("")).toBeNull();
    expect(noteProblem("ke 0812 3456 7890")).toMatch(/nomor rekening/);
    expect(noteProblem("1234-5678-9012")).toMatch(/nomor rekening/);
    expect(noteProblem("x".repeat(201))).toMatch(/terlalu panjang/);
  });
});

describe("Pay history client", () => {
  it("lists payments newest first, in the range and status asked, and pages by cursor", async () => {
    const { calls, pay } = fake();
    await pay.listPayments({ from: new Date("2026-11-07T00:00:00Z"), status: "created,pending", cursor: "abc", limit: 25 });
    const url = new URL(calls[1]!.url);
    expect(url.pathname).toBe("/v1/payments");
    expect(Object.fromEntries(url.searchParams)).toEqual({ merchant_id: MERCHANT, order: "desc", limit: "25", created_from: "2026-11-07T00:00:00.000Z", status: "created,pending", cursor: "abc" });
  });

  it("lists the refund queue, asks for a refund and completes one with the staff name and a note, never a destination", async () => {
    const { calls, pay } = fake({ data: [], next_cursor: null, refund_id: "r" });
    await pay.listRefunds({ status: "pending_manual", limit: 100 });
    await pay.requestRefund("p1", { amount: 84_000, reason: "Salah pesanan" }, "k1");
    await pay.completeRefund("r1", { note: "Ref 8812", actorName: "Rina" }, "k2");
    const [, queue, ask, done] = calls;
    expect(queue!.url).toBe(`https://pay.test/v1/refunds?merchant_id=${MERCHANT}&limit=100&status=pending_manual`);
    expect(ask).toMatchObject({ method: "POST", url: "https://pay.test/v1/payments/p1/refunds", headers: expect.objectContaining({ "idempotency-key": "studio-refund:k1" }) });
    expect(JSON.parse(ask!.body!)).toEqual({ amount: 84_000, reason: "Salah pesanan" });
    expect(done).toMatchObject({ method: "POST", url: "https://pay.test/v1/refunds/r1/complete", headers: expect.objectContaining({ "idempotency-key": "studio-refund-done:k2" }) });
    expect(JSON.parse(done!.body!)).toEqual({ note: "Ref 8812", actor_name: "Rina" });
  });

  it("refuses a refund that is not whole rupiah before it asks Pay", async () => {
    const { calls, pay } = fake();
    await expect(pay.requestRefund("p1", { amount: 10.5, reason: "x" }, "k")).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe("history survives what Pay sends back (#1449)", () => {
  it("leaves out half-filled rows and reads a missing refund list as empty", async () => {
    const good = { payment_id: "p1", reference: "r1", created_at: "2026-11-14T00:00:00Z", amount: 1 };
    const payments = await fake({ data: [good, { payment_id: "p2" }, null], next_cursor: null }).pay.listPayments({ limit: 25 });
    expect(payments.data).toEqual([{ ...good, refunds: [] }]);
    const refunds = await fake({ data: [{ refund_id: "f1", payment: { reference: "r1" } }, { refund_id: "f2" }], next_cursor: null }).pay.listRefunds({ limit: 5 });
    expect(refunds.data.map((r) => r.refund_id)).toEqual(["f1"]);
  });

  it("gives up on a call that never answers, as a retryable Pay error", async () => {
    await expect(withDeadline(new Promise(() => {}), 10)).rejects.toMatchObject({ retryable: true });
    await expect(withDeadline(Promise.resolve(1), 10)).resolves.toBe(1);
  });
});

describe("refund amount", () => {
  it("takes whole rupiah of at least 1 and refuses zero, negative, text, decimals and empty", () => {
    expect(parseRefundAmount("5000")).toBe(5000);
    expect(parseRefundAmount(" 8000 ")).toBe(8000);
    for (const bad of ["", "0", "-5000", "+5000", "abc", "5.5", "5,000", "1e3", "99999999999999999"]) expect(parseRefundAmount(bad), bad).toBeNull();
  });
});
