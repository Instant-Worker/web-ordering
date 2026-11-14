import { describe, expect, it, vi } from "vitest";

const health = vi.hoisted(() => ({ query: vi.fn(), errors: [] as unknown[] }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({ selectNoFrom: () => ({ executeTakeFirst: health.query }) }) }));
vi.mock("@/server/telemetry/posthog", () => ({ captureServerError: (...args: unknown[]) => health.errors.push(args) }));

const { GET } = await import("@/app/api/health/route");

describe("GET /api/health", () => {
  it("reports readiness without exposing database details", async () => {
    health.query.mockResolvedValueOnce({ ready: 1 });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("names the build when the image carries its commit", async () => {
    vi.resetModules();
    vi.stubEnv("APP_COMMIT", "8aed71b34f6e5136bcd70ff4b908ed88edb79d7a");
    health.query.mockResolvedValueOnce({ ready: 1 });
    const { GET: withCommit } = await import("@/app/api/health/route");
    expect(await (await withCommit()).json()).toEqual({ status: "ok", commit: "8aed71b34f6e5136bcd70ff4b908ed88edb79d7a" });
    vi.unstubAllEnvs();
  });

  it("returns 503 and reports database failures", async () => {
    health.query.mockRejectedValueOnce(new Error("database unavailable"));
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
    expect(health.errors).toHaveLength(1);
    expect(health.errors[0]).toEqual([expect.any(Error), { service: "platform", tags: { check: "health" } }]);
  });
});
