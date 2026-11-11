import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const tick = vi.hoisted(() => ({ release: vi.fn(), messages: [] as unknown[] }));
vi.mock("@/server/counter/printing", () => ({ releaseScheduledKitchenTickets: tick.release }));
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
const report = (errors: { orderId: string; message: string }[] = []) => ({ released: ["o1"], errors });

const call = (authorization?: string) =>
  POST(
    new Request("https://servana.test/api/internal/pos/tick", {
      method: "POST",
      headers: authorization ? { authorization } : {},
    }) as unknown as NextRequest,
  );

describe("POST /api/internal/pos/tick (kitchen release)", () => {
  beforeEach(() => {
    vi.stubEnv("POS_CRON_SECRET", SECRET);
    tick.release.mockReset();
    tick.release.mockResolvedValue(report());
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
    expect(tick.release).not.toHaveBeenCalled();
  });

  it("runs a pass and answers 200 with how many it released", async () => {
    const events = recordTelemetry();
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ kitchen: { released: 1 }, errors: [] });
    expect(tick.release).toHaveBeenCalledTimes(1);
    expect(tick.messages).toHaveLength(0);
    expect(events.map((event) => event.event)).toEqual(["pos.tick_completed"]);
    expect(events[0].properties).toMatchObject({ kitchen_released: 1, errors: 0 });
    expect(events[0].properties.duration_ms).toEqual(expect.any(Number));
  });

  it("answers 500 and reports when the pass has errors", async () => {
    const errors = [{ orderId: "o2", message: "printer unreachable" }];
    tick.release.mockResolvedValue(report(errors));
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ errors });
    expect(tick.messages).toHaveLength(1);
  });
});
