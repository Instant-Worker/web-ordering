import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadKeys } from "../src/auth.ts";
import type { Deps } from "../src/deps.ts";

const app = createApp({} as Deps, loadKeys());

describe("app", () => {
  it("answers the health check", async () => {
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("answers an unknown route with the stable error body", async () => {
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string; request_id: string } };
    expect(body.error.code).toBe("not_found");
    expect(body.error.request_id).toBeTruthy();
  });

  it("refuses a request without a token", async () => {
    const res = await app.request("/v1/payments", { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
  });

  it("stops guessing a client secret: 10 failures, then 429, per client", async () => {
    const guarded = createApp({ db: { selectFrom: () => ({ selectAll: () => ({ where: () => ({ executeTakeFirst: async () => undefined }) }) }) }, now: () => new Date("2026-11-10T12:00:00Z") } as unknown as Deps, loadKeys());
    const body = JSON.stringify({ client_id: "00000000-0000-7000-8000-0000000000c1", client_secret: "x" });
    const post = () => guarded.request("/v1/auth/token", { method: "POST", headers: { "content-type": "application/json" }, body });
    for (let i = 0; i < 10; i++) expect((await post()).status).toBe(401);
    expect((await post()).status).toBe(429);
  });
});
