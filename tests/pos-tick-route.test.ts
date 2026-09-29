import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const tick = vi.hoisted(() => ({ runPosTick: vi.fn(), messages: [] as unknown[] }));
vi.mock("@/server/pos/runner", () => ({ runPosTick: tick.runPosTick }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/telemetry/posthog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/telemetry/posthog")>()),
  captureServerMessage: (...args: unknown[]) => {
    tick.messages.push(args);
  },
}));

import { POST } from "@/app/api/internal/pos/tick/route";
import { recordTelemetry, stopRecordingTelemetry } from "@/server/telemetry/posthog";

const SECRET = "pos-cron-secret-0123456789abcdef-0123";
const counts = () => ({ succeeded: 0, retry: 0, dead: 0, skipped: 0 });
const report = (errors: unknown[] = [], warnings: unknown[] = []) => ({ orders: { ...counts(), succeeded: 1 }, menus: counts(), held: [], errors, warnings });

const call = (authorization?: string) =>
  POST(
    new Request("https://servana.test/api/internal/pos/tick", {
      method: "POST",
      headers: authorization ? { authorization } : {},
    }) as unknown as NextRequest,
  );

describe("POST /api/internal/pos/tick", () => {
  beforeEach(() => {
    vi.stubEnv("POS_CRON_SECRET", SECRET);
    tick.runPosTick.mockReset();
    tick.runPosTick.mockResolvedValue(report());
    tick.messages.length = 0;
    recordTelemetry();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    stopRecordingTelemetry();
  });

  it("answers 404 without the secret, with a wrong one, or when the secret is not set or too short", async () => {
    expect((await call()).status).toBe(404);
    expect((await call(`Bearer ${SECRET}x`)).status).toBe(404);
    expect((await call(SECRET)).status).toBe(404);
    vi.stubEnv("POS_CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(404);
    vi.stubEnv("POS_CRON_SECRET", "short");
    expect((await call("Bearer short")).status).toBe(404);
    expect(tick.runPosTick).not.toHaveBeenCalled();
  });

  it("runs nothing while the pos-background-jobs flag is off", async () => {
    recordTelemetry({ "pos-background-jobs": false });
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ skipped: "pos-background-jobs is off" });
    expect(tick.runPosTick).not.toHaveBeenCalled();
  });

  it("runs a pass and answers 200 with its counts", async () => {
    recordTelemetry({ "pos-background-jobs": true });
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ orders: { succeeded: 1 }, errors: [] });
    expect(tick.runPosTick).toHaveBeenCalledTimes(1);
    expect(tick.messages).toHaveLength(0);
  });

  it("answers 200 and logs a warning once when the pass ignored config keys", async () => {
    recordTelemetry({ "pos-background-jobs": true });
    const warnings = [{ integrationId: "i1", message: 'config key "rollout_note" is not used and was ignored' }];
    tick.runPosTick.mockResolvedValue(report([], warnings));
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect(tick.messages).toEqual([["POS tick ignored config keys", expect.objectContaining({ level: "warning", extra: { warnings } })]]);
  });

  it("answers 500 and reports when the pass has errors", async () => {
    recordTelemetry({ "pos-background-jobs": true });
    const errors = [{ integrationId: "i1", jobId: null, message: "config.base_url is missing" }];
    tick.runPosTick.mockResolvedValue(report(errors));
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ errors });
    expect(tick.messages).toHaveLength(1);
  });
});
