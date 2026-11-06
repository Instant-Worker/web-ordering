import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ result: { status: "denied" } as { status: string; store?: unknown }, tokens: [] as unknown[], loaded: 0 }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/order/queue-screens", () => ({
  openQueueScreen: async (_db: unknown, _ip: string, _slug: string, _code: string, token: unknown) => {
    state.tokens.push(token);
    return state.result;
  },
}));
vi.mock("@/server/order/queue", () => ({
  loadQueue: async () => {
    state.loaded += 1;
    return [{ label: "27", kind: "buzzer", column: "ready", taken: false }];
  },
}));

process.env.DATABASE_URL = "postgres://unused";
const { GET } = await import("../src/app/order/[tenantSlug]/antrean/[storeCode]/data/route");

const call = (query = "") =>
  GET(new NextRequest(`http://x/order/nostro-cafe/antrean/TBT/data${query}`, { headers: { "x-forwarded-for": "9.9.9.9" } }), { params: Promise.resolve({ tenantSlug: "nostro-cafe", storeCode: "TBT" }) });

describe("queue data route (ORD2-13c)", () => {
  beforeEach(() => {
    state.result = { status: "denied" };
    state.tokens = [];
    state.loaded = 0;
  });

  it("answers 401 with no queue data when there is no valid token", async () => {
    for (const query of ["", "?k=salah"]) {
      const res = await call(query);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ error: { code: "unauthorized" } });
    }
    expect(state.loaded).toBe(0);
    expect(state.tokens).toEqual([null, "salah"]);
  });

  it("answers 429 when the address is held, still without data", async () => {
    state.result = { status: "limited" };
    expect((await call("?k=x")).status).toBe(429);
    expect(state.loaded).toBe(0);
  });

  it("returns the queue for a paired screen, and only numbers and codes", async () => {
    state.result = { status: "ok", store: { merchant_id: "m", store_id: "s", store_name: "Nostro", timezone: "Asia/Jakarta" } };
    const res = await call("?k=benar");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries: unknown[]; at: string };
    expect(body.entries).toEqual([{ label: "27", kind: "buzzer", column: "ready", taken: false }]);
    expect(JSON.stringify(body)).not.toContain("Nostro");
  });
});
