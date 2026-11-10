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
});
