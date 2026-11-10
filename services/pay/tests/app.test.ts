import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";

describe("app", () => {
  it("answers the health check", async () => {
    const res = await createApp().request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("answers an unknown route with the stable error body", async () => {
    const res = await createApp().request("/nope");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string; request_id: string } };
    expect(body.error.code).toBe("not_found");
    expect(body.error.request_id).toBeTruthy();
  });
});
