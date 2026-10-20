import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const inbound = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock("@/server/owner-summary/reply", () => ({ handleQontakInbound: inbound.handle }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/limits", () => ({ consumeRate: async () => true }));

import { POST } from "@/app/api/whatsapp/qontak/inbound/route";
import { recordTelemetry, stopRecordingTelemetry } from "@/server/telemetry/posthog";

const call = (body: unknown) =>
  POST(new NextRequest("https://servana.test/api/whatsapp/qontak/inbound?token=t", { method: "POST", body: JSON.stringify(body) }));

/**
 * Review of #347: what the webhook decided is visible without SQL. Each authenticated or refused call
 * reports its outcome to PostHog, so the first real Qontak message shows whether it was read.
 */
describe("POST /api/whatsapp/qontak/inbound", () => {
  beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://unused");
    inbound.handle.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    stopRecordingTelemetry();
  });

  it("reports each outcome, and nothing of the message", async () => {
    const events = recordTelemetry();
    for (const outcome of ["unknown_merchant", "ambiguous", "not_locked", "activated"] as const) {
      inbound.handle.mockResolvedValueOnce({ status: 200, outcome });
      expect((await call({ id: "m", text: "AKTIFKAN RINGKASAN NOSTRO" })).status).toBe(200);
    }
    inbound.handle.mockResolvedValueOnce({ status: 401, outcome: "unauthorized" });
    expect((await call({})).status).toBe(401);
    const reported = events.filter((e) => e.event === "crm.whatsapp_inbound");
    expect(reported.map((e) => e.properties.outcome)).toEqual(["unknown_merchant", "ambiguous", "not_locked", "activated", "unauthorized"]);
    expect(JSON.stringify(reported)).not.toContain("AKTIFKAN");
  });

  it("caps the body in bytes, so multi-byte text under the character count is still refused", async () => {
    // 30,000 characters of three bytes each: 90 KB, over the 64 KB cap.
    expect((await call({ id: "m", text: "€".repeat(30_000) })).status).toBe(413);
    expect(inbound.handle).not.toHaveBeenCalled();
  });
});
