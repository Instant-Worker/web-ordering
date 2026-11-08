import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ outcome: { kind: "off", reason: "switch" } as unknown, input: undefined as Record<string, unknown> | undefined, cookie: undefined as string | undefined, channels: ["dine_in", "takeaway"] }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => (name === "kak_servi_session" && state.cookie ? { value: state.cookie } : undefined) }) }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/telemetry/posthog", () => ({ captureServerError: () => undefined }));
vi.mock("@/server/ai/order-agent", () => ({ getOrderInterpreter: () => null }));
vi.mock("@/server/order/place", () => ({
  GuestOrderError: class extends Error {},
  findMerchant: async () => ({ id: "m1" }),
  findEntry: async () => ({ storeId: "s1", channels: state.channels }),
}));
vi.mock("@/server/robot/web-chat", () => ({
  MAX_WEB_TEXT: 300,
  answerWebChat: async (_db: unknown, input: Record<string, unknown>) => {
    state.input = input;
    return state.outcome;
  },
}));

const { POST } = await import("../src/app/order/[tenantSlug]/kak-servi/route");

const call = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new NextRequest("http://x/order/nostro-cafe/kak-servi", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), {
    params: Promise.resolve({ tenantSlug: "nostro-cafe" }),
  });

describe("POST kak-servi route (ROB-02b, ADR-107)", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://unused";
    state.outcome = { kind: "off", reason: "switch" };
    state.input = undefined;
    state.cookie = undefined;
    state.channels = ["dine_in", "takeaway"];
  });

  it("refuses a body that is not JSON, empty or too long, before anything is read", async () => {
    expect((await call("{", {})).status).toBe(400);
    expect((await call({ text: "   " })).status).toBe(400);
    expect((await call({ text: "x".repeat(301) })).status).toBe(400);
    expect((await call({ text: 5 })).status).toBe(400);
    expect((await call("{}", { "content-type": "text/plain" })).status).toBe(415);
    expect(state.input).toBeUndefined();
  });

  it("passes the branch of the guest's link, the address and a fresh session cookie, and the answer carries nothing but the typed answer", async () => {
    state.outcome = { kind: "reply", reply: "greeting", actions: [], unmatched: [], unavailable: [], overLimit: [] };
    const response = await call({ text: "halo", channel: "takeaway", merchantId: "other", storeId: "other" });
    expect(response.status).toBe(200);
    expect(state.input).toMatchObject({ merchantId: "m1", storeId: "s1", channel: "takeaway", ip: "9.9.9.9", text: "halo", reader: null });
    expect(Object.keys(await response.json()).sort()).toEqual(["actions", "kind", "overLimit", "reply", "unavailable", "unmatched"]);
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain(`kak_servi_session=${state.input!.sessionId}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toContain("Path=/order/nostro-cafe");
  });

  it("passes a remove action through as the typed answer", async () => {
    state.outcome = { kind: "reply", reply: "order", actions: [{ type: "remove", dishId: "d1", name: "Es Teh Manis" }], unmatched: [], unavailable: [], overLimit: [] };
    const response = await call({ text: "hapus es teh" });
    expect((await response.json()).actions).toEqual([{ type: "remove", dishId: "d1", name: "Es Teh Manis" }]);
  });

  it("keeps the session of a valid cookie and replaces one that is not a UUID", async () => {
    state.cookie = "0a1b2c3d-0000-4000-8000-00000000aaaa";
    const kept = await call({ text: "halo" });
    expect(state.input!.sessionId).toBe(state.cookie);
    expect(kept.headers.get("set-cookie")).toBeNull();
    state.cookie = "not-a-uuid";
    await call({ text: "halo" });
    expect(state.input!.sessionId).not.toBe("not-a-uuid");
  });

  it("takes the price channel from the link: the browser may only pick among the channels the link has", async () => {
    state.channels = ["dine_in"];
    await call({ text: "halo", channel: "takeaway" });
    expect(state.input!.channel).toBe("dine_in");
  });

  it("answers 429 with the scope when a limit is reached", async () => {
    state.outcome = { kind: "limited", scope: "session" };
    const response = await call({ text: "halo" });
    expect(response.status).toBe(429);
    expect((await response.json()).error).toMatchObject({ code: "rate_limited", scope: "session" });
  });
});

describe("the model and its key never reach the browser (ADR-107)", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const file = path.join(dir, name);
      return statSync(file).isDirectory() ? walk(file) : /\.(ts|tsx)$/.test(name) ? [file] : [];
    });

  it("no browser file imports the AI or robot server code, reads the key or names the model's environment", () => {
    const browser = [...walk("src/components"), ...walk("src/lib")].filter((file) => !file.includes("/admin/"));
    const offenders = browser.filter((file) => /@\/server\/(ai|robot)\/|process\.env\.(ANTHROPIC|AI_)|@anthropic-ai/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("the route's only import of the model is the server reader", () => {
    const route = readFileSync("src/app/order/[tenantSlug]/kak-servi/route.ts", "utf8");
    expect(route).toContain('from "@/server/ai/order-agent"');
    expect(route).not.toMatch(/ANTHROPIC|NextResponse\.json\([^)]*(model|apiKey)/);
  });
});
