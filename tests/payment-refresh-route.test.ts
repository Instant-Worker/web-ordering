import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const calls = vi.hoisted(() => ({ rate: [] as string[], refuse: new Set<string>(), asked: [] as string[], outcome: "pending", merchant: true as boolean }));
vi.mock("@/server/db/client", () => ({
  getDb: () => ({
    selectFrom: () => ({ select: () => ({ where: function where() { return this; }, executeTakeFirst: async () => (calls.merchant ? { id: "m1" } : undefined) }) }),
  }),
}));
vi.mock("@/server/limits", () => ({
  consumeRate: async (_db: unknown, kind: string, subject: string) => {
    calls.rate.push(`${kind}:${subject}`);
    return !calls.refuse.has(kind);
  },
}));
vi.mock("@/server/payments/online", () => ({
  checkPaymentNow: async (_db: unknown, merchantId: string, orderId: string) => {
    calls.asked.push(`${merchantId}:${orderId}`);
    return { outcome: calls.outcome, session: null };
  },
}));
vi.mock("@/server/order/place", () => ({ getGuestOrder: async () => ({ id: "o", paymentStatus: "pending" }) }));
vi.mock("@/server/telemetry/posthog", () => ({ captureServerError: () => undefined }));

const { POST } = await import("../src/app/order/[tenantSlug]/orders/[orderId]/payment/refresh/route");

const ID = "0A1B2C3D-0000-4000-8000-00000000AAAA";
const call = (orderId = ID) =>
  POST(new NextRequest(`http://x/order/nostro-cafe/orders/${orderId}/payment/refresh`, { method: "POST", headers: { "x-forwarded-for": "9.9.9.9" } }), {
    params: Promise.resolve({ tenantSlug: "nostro-cafe", orderId }),
  });

describe("POST payment/refresh: the guest's \"Saya sudah bayar\" (PAY-15)", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://unused";
    calls.rate.length = 0;
    calls.refuse.clear();
    calls.asked.length = 0;
    calls.outcome = "pending";
    calls.merchant = true;
  });

  it("counts the address and the order id in lower case, asks once, and answers with the outcome and the order", async () => {
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: "pending", order: { id: "o", paymentStatus: "pending" } });
    expect(calls.rate).toEqual(["payment_check_ip:9.9.9.9", `payment_manual_check_order:${ID.toLowerCase()}`]);
    expect(calls.asked).toEqual([`m1:${ID.toLowerCase()}`]);
  });

  it("refuses with 429 and asks nothing when one order has been checked too often", async () => {
    calls.refuse.add("payment_manual_check_order");
    expect((await call()).status).toBe(429);
    expect(calls.asked).toEqual([]);
  });

  it("refuses with 429 when the address is over its limit, before it counts the order", async () => {
    calls.refuse.add("payment_check_ip");
    expect((await call()).status).toBe(429);
    expect(calls.rate).toEqual(["payment_check_ip:9.9.9.9"]);
    expect(calls.asked).toEqual([]);
  });

  it("answers 503 with the order when the gateway did not answer", async () => {
    calls.outcome = "unavailable";
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "unavailable" }, order: { id: "o" } });
  });

  it("answers 404 for an id that is not a UUID or a merchant that is not active, without asking the gateway", async () => {
    expect((await call("not-a-uuid")).status).toBe(404);
    calls.merchant = false;
    expect((await call()).status).toBe(404);
    expect(calls.asked).toEqual([]);
  });
});
