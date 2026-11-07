import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ ask: undefined as Record<string, unknown> | undefined, event: undefined as Record<string, unknown> | undefined, allowed: true, known: true }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/limits", () => ({ consumeRate: async () => state.allowed }));
vi.mock("@/server/telemetry/posthog", () => ({ captureServerError: () => undefined }));
vi.mock("@/server/order/place", () => ({
  GuestOrderError: class extends Error {},
  findMerchant: async () => ({ id: "m1" }),
  findEntry: async () => ({ storeId: "s1", channels: ["dine_in", "takeaway"] }),
}));
vi.mock("@/server/robot/offer-service", () => ({
  MAX_CART_DISHES: 50,
  offerForWeb: async (_db: unknown, input: Record<string, unknown>) => {
    state.ask = input;
    return null;
  },
  recordOfferEvent: async (_db: unknown, input: Record<string, unknown>) => {
    state.event = input;
    return state.known;
  },
}));

const { POST } = await import("../src/app/order/[tenantSlug]/kak-servi/offer/route");
const ID = "0a1b2c3d-0000-4000-8000-00000000aaaa";
const call = (body: unknown) =>
  POST(new NextRequest("http://x/order/nostro-cafe/kak-servi/offer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ tenantSlug: "nostro-cafe" }) });

describe("POST kak-servi/offer route (ROB-05a)", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://unused";
    state.ask = state.event = undefined;
    state.allowed = true;
    state.known = true;
  });

  it("takes the branch from the guest's link and passes only well-formed ids and known ways, the engine decides the rest", async () => {
    const response = await call({ op: "next", merchantId: "other", storeId: "other", cartDishIds: [ID, "x", 5], shown: [ID], stopped: true, notFit: ["context", "upsize"], lang: "en" });
    expect(await response.json()).toEqual({ offer: null });
    expect(state.ask).toMatchObject({ merchantId: "m1", storeId: "s1", cartDishIds: [ID], shown: [ID], stopped: true, notFit: ["context"], lang: "en" });
    expect(response.headers.get("set-cookie")).toMatch(/kak_servi_session=.*HttpOnly/i);
  });

  it("logs an event only with a valid offer id and a known event", async () => {
    expect((await call({ op: "event", offerId: "nope", event: "accepted" })).status).toBe(400);
    expect((await call({ op: "event", offerId: ID, event: "shown" })).status).toBe(400);
    expect((await call({ op: "event", offerId: ID, event: "declined" })).status).toBe(200);
    expect(state.event).toMatchObject({ merchantId: "m1", storeId: "s1", offerId: ID, event: "declined" });
    state.known = false;
    expect((await call({ op: "event", offerId: ID, event: "declined" })).status).toBe(404);
  });

  it("answers 429 when the session or address limit is reached, before anything is read", async () => {
    state.allowed = false;
    expect((await call({ op: "next" })).status).toBe(429);
    expect(state.ask).toBeUndefined();
  });
});
