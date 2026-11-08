import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ ask: undefined as Record<string, unknown> | undefined, event: undefined as Record<string, unknown> | undefined, answer: undefined as Record<string, unknown> | undefined, allowed: true, known: true, member: undefined as string | undefined, asked: [] as unknown[][] }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => (name === "servana_member" && state.member ? { value: state.member } : undefined) }) }));
vi.mock("@/server/robot/guest-history", () => ({
  verifiedCustomerOfSession: async (...args: unknown[]) => {
    state.asked.push(args);
    return "customer-1";
  },
}));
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
  MAX_LINE_OPTIONS: 20,
  answerHeadcount: async (_db: unknown, input: Record<string, unknown>) => {
    state.answer = input;
    return null;
  },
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
    state.ask = state.event = state.answer = state.member = undefined;
    state.asked = [];
    state.allowed = true;
    state.known = true;
  });

  it("takes the branch from the guest's link and passes only well-formed ids and known ways, the engine decides the rest", async () => {
    const response = await call({ op: "next", merchantId: "other", storeId: "other", cartDishIds: [ID, "x", 5], shown: [ID], stopped: true, notFit: ["context", "bogus", "upsize"], lang: "en" });
    expect(await response.json()).toEqual({ offer: null });
    expect(state.ask).toMatchObject({ merchantId: "m1", storeId: "s1", cartDishIds: [ID], shown: [ID], stopped: true, notFit: ["context", "upsize"], lang: "en" });
    expect(response.headers.get("set-cookie")).toMatch(/kak_servi_session=.*HttpOnly/i);
  });

  it("lets the engine ask who the guest is only through the member cookie, never from the request body", async () => {
    state.member = "svg_cookie-token";
    await call({ op: "next", customerId: "customer-9", verifiedCustomer: "customer-9", memberToken: "svg_body-token" });
    const resolve = state.ask?.verifiedCustomer as () => Promise<string | null>;
    expect(state.asked).toEqual([]);
    expect(await resolve()).toBe("customer-1");
    expect(state.asked).toEqual([[expect.anything(), "m1", "svg_cookie-token", expect.any(Date)]]);
    expect(state.ask).not.toHaveProperty("customerId");
  });

  it("passes cart lines with a dish id, well-formed option ids and a quantity of 1 to 99, and drops the rest", async () => {
    const lines = [{ dishId: ID, options: [{ id: ID, parents: [ID, "x"], qty: 2 }, { id: "x", parents: [], qty: 1 }, { id: ID, qty: 0 }, 7], quantity: 2, price: 1 }, { dishId: "x", options: [], quantity: 1 }, { dishId: ID, options: [], quantity: 0 }, { dishId: ID, options: [], quantity: 1.5 }, { dishId: ID, options: [], quantity: 100 }, "nope"];
    await call({ op: "next", cartLines: lines });
    expect(state.ask?.cartLines).toEqual([{ dishId: ID, options: [{ id: ID, parents: [ID], qty: 2 }], quantity: 2, noted: true }]);
    await call({ op: "next", cartLines: "nope" });
    expect(state.ask?.cartLines).toEqual([]);
  });

  it("takes a line as plain only when the page says it has no note; a missing or odd flag counts as a note", async () => {
    await call({ op: "next", cartLines: [{ dishId: ID, quantity: 1, noted: false }, { dishId: ID, quantity: 1, noted: true }, { dishId: ID, quantity: 1 }, { dishId: ID, quantity: 1, noted: "no" }] });
    expect((state.ask?.cartLines as { noted: boolean }[]).map((l) => l.noted)).toEqual([false, true, true, true]);
  });

  it("keeps the shown keys the chat sends: a dish id, `way:dish id` for a change to a line, and a way with no dish; drops the rest", async () => {
    const keys = [ID, `upsize:${ID}`, `headcount:${ID}`, "threshold", `complement:${ID}`, `upsize:x`, `bogus:${ID}`, `upsize:${ID}:${ID}`, "upsize", "x", 7];
    await call({ op: "next", shown: keys });
    expect(state.ask?.shown).toEqual([ID, `upsize:${ID}`, `headcount:${ID}`, "threshold", `complement:${ID}`]);
  });

  it("answers the headcount question only with an offer id and a number of people from 1 to 5", async () => {
    for (const body of [{ op: "headcount", people: 2 }, { op: "headcount", offerId: ID }, { op: "headcount", offerId: ID, people: 0 }, { op: "headcount", offerId: ID, people: 6 }, { op: "headcount", offerId: ID, people: "2" }]) {
      expect((await call(body)).status).toBe(400);
    }
    expect(state.answer).toBeUndefined();
    const response = await call({ op: "headcount", offerId: ID, people: 5, cartDishIds: [ID], stopped: false });
    expect(await response.json()).toEqual({ offer: null });
    expect(state.answer).toMatchObject({ merchantId: "m1", storeId: "s1", offerId: ID, people: 5, cartDishIds: [ID] });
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
