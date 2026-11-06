import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const calls = vi.hoisted(() => ({ rate: [] as string[], refuse: new Set<string>(), change: 0 }));
vi.mock("@/server/db/client", () => ({
  getDb: () => ({
    selectFrom: () => ({ select: () => ({ where: function where() { return this; }, executeTakeFirst: async () => ({ id: "m1" }) }) }),
  }),
}));
vi.mock("@/server/limits", () => ({
  consumeRate: async (_db: unknown, kind: string, subject: string) => {
    calls.rate.push(`${kind}:${subject}`);
    return !calls.refuse.has(kind);
  },
}));
vi.mock("@/server/order/buzzer", () => ({
  BuzzerError: class extends Error {},
  changeOrderBuzzer: async () => {
    calls.change += 1;
    return { buzzerNumber: 5 };
  },
}));
vi.mock("@/server/order/place", () => ({ GUEST_ORDER_SOURCES: ["web"], getGuestOrder: async () => ({ id: "o" }) }));

const { POST } = await import("../src/app/order/[tenantSlug]/orders/[orderId]/buzzer/route");

const ID = "0A1B2C3D-0000-4000-8000-00000000AAAA";
const call = () =>
  POST(new NextRequest("http://x/order/nostro-cafe/orders/" + ID + "/buzzer", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9" }, body: JSON.stringify({ buzzerNumber: "5" }) }), {
    params: Promise.resolve({ tenantSlug: "nostro-cafe", orderId: ID }),
  });

describe("POST buzzer: limits per address and per order (ORD2-13b, ADR-099)", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://unused";
    calls.rate.length = 0;
    calls.refuse.clear();
    calls.change = 0;
  });

  it("counts the order id in lower case as well as the address, then changes the number", async () => {
    expect((await call()).status).toBe(200);
    expect(calls.rate).toEqual(["guest_buzzer_ip:9.9.9.9", `guest_buzzer_order:${ID.toLowerCase()}`]);
    expect(calls.change).toBe(1);
  });

  it("refuses with 429 and changes nothing when one order has been tried too often, whoever holds the id", async () => {
    calls.refuse.add("guest_buzzer_order");
    const response = await call();
    expect(response.status).toBe(429);
    expect(calls.change).toBe(0);
  });

  it("refuses with 429 when the address is over its limit, before it counts the order", async () => {
    calls.refuse.add("guest_buzzer_ip");
    expect((await call()).status).toBe(429);
    expect(calls.rate).toEqual(["guest_buzzer_ip:9.9.9.9"]);
  });
});
