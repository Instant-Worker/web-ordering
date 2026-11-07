import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const A = "0a1b2c3d-0000-4000-8000-00000000aaaa";
const state = vi.hoisted(() => ({ allowed: true, request: undefined as Record<string, unknown> | undefined, outcome: undefined as unknown[] | undefined, channels: ["dine_in"] as string[], channel: undefined as unknown }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/crm/db", () => ({ crmDb: (db: unknown) => db }));
vi.mock("@/server/telemetry/posthog", () => ({ captureServerError: () => undefined }));
vi.mock("@/server/limits", () => ({ consumeRate: async () => state.allowed }));
vi.mock("@/server/crm-bridge", () => ({
  loadCatalog: async (_db: unknown, _m: string, _s: string, channel: unknown) => {
    state.channel = channel;
    return [{ id: A, name: "Kopi", price: 20000, categoryIds: [], imageUrl: null, available: true }];
  },
}));
vi.mock("@/server/crm/recommendations", () => ({
  getRecommendations: async (_db: unknown, request: Record<string, unknown>) => {
    state.request = request;
    return [{ impressionId: "i1", recoSource: "popular", dishId: "d2", headline: "Paling laris di sini" }];
  },
  recordOfferOutcome: async (_db: unknown, merchantId: string, id: string, outcome: string) => {
    state.outcome = [merchantId, id, outcome];
    return true;
  },
}));
vi.mock("@/server/order/place", () => ({
  GuestOrderError: class extends Error {},
  findMerchant: async () => ({ id: "m1" }),
  findEntry: async () => ({ storeId: "s1", table: null, channels: state.channels }),
}));

const { POST } = await import("../src/app/order/[tenantSlug]/suggestions/route");
const call = (body: unknown) =>
  POST(new NextRequest("http://x/order/nostro-cafe/suggestions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), {
    params: Promise.resolve({ tenantSlug: "nostro-cafe" }),
  });

describe("POST suggestions route (ORD2-18b)", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://unused";
    Object.assign(state, { allowed: true, request: undefined, outcome: undefined, channels: ["dine_in"], channel: undefined });
  });

  it("prices the cart from the menu, not from the browser, and keeps its quantity", async () => {
    const response = await call({ placement: "cart", lines: [{ dishId: A, qty: 2, lineTotal: 1, price: 1 }, { dishId: "not-a-uuid", qty: 1 }] });
    expect((await response.json()).offer.dishId).toBe("d2");
    expect(state.request).toMatchObject({ merchantId: "m1", storeId: "s1", source: "web", placement: "cart", limit: 1, skipUpsize: true, cart: [{ dishId: A, qty: 2, lineTotal: 40000, optionIds: [] }] });
  });

  it("offers nothing for a cart with no dish the store sells, and falls back to takeaway when the link has no channel", async () => {
    state.channels = [];
    expect(await (await call({ placement: "cart", lines: [{ dishId: "0a1b2c3d-0000-4000-8000-00000000bbbb", qty: 1 }] })).json()).toEqual({ offer: null });
    expect(state.channel).toBe("takeaway");
    expect(state.request).toBeUndefined();
  });

  it("answers the menu row with several picks, and takes the cart's channel only if the store serves it", async () => {
    state.channels = ["dine_in", "takeaway"];
    const body = await (await call({ placement: "dish", channel: "takeaway", lines: [{ dishId: A, qty: 1 }] })).json();
    expect(body.offers).toHaveLength(1);
    expect(state.request).toMatchObject({ placement: "dish", limit: 6, skipUpsize: true });
    expect(state.channel).toBe("takeaway");
    await call({ placement: "cart", channel: "delivery", lines: [{ dishId: A, qty: 1 }] });
    expect(state.channel).toBe("dine_in");
  });

  it("records the guest's answer for this merchant only, and refuses an unknown answer", async () => {
    expect((await call({ impressionId: "i1", outcome: "dismissed" })).status).toBe(200);
    expect(state.outcome).toEqual(["m1", "i1", "dismissed"]);
    state.outcome = undefined;
    expect((await call({ impressionId: "i1", outcome: "purchased" })).status).toBe(400);
    expect(state.outcome).toBeUndefined();
  });

  it("answers 429 when the network limit is reached, before reading anything", async () => {
    state.allowed = false;
    expect((await call({ placement: "cart", lines: [] })).status).toBe(429);
    expect(state.request).toBeUndefined();
  });

  it("passes the dishes the menu row already counted to the dish placement only, valid ids only (#1050)", async () => {
    await call({ placement: "dish", lines: [{ dishId: A, qty: 1 }], counted: [A, "x", 3] });
    expect(state.request).toMatchObject({ placement: "dish", countedDishIds: [A] });
    await call({ placement: "cart", lines: [{ dishId: A, qty: 1 }], counted: [A] });
    expect(state.request).toMatchObject({ placement: "cart", countedDishIds: [] });
  });
});
