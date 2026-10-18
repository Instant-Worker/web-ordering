import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const state = vi.hoisted(() => ({ allowed: false, queueSample: vi.fn() }));

class NotFound extends Error {}

vi.mock("@/app/admin/(app)/m/[merchant]/ringkasan-harian/access", () => ({
  requireSummaryAccess: vi.fn(async () => {
    if (!state.allowed) throw new NotFound("NEXT_NOT_FOUND");
    return { access: { merchantId: "m1", membershipId: null, permissions: new Set(["report.read"]) } };
  }),
}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/crm/messaging", () => ({ configuredSender: vi.fn() }));
vi.mock("@/server/owner-summary/job", () => ({ queueSample: state.queueSample, dispatchOwnerSummaryMessages: vi.fn() }));
vi.mock("@/server/owner-summary/preview", () => ({
  // WhatsApp is not connected in these tests.
  whatsAppConnection: () => ({ mode: "off", connected: false }),
  sampleBlockedReason: () => "Belum bisa dikirim karena WhatsApp belum tersambung.",
  summaryPreview: vi.fn(),
}));
vi.mock("@/server/telemetry/staff", () => ({ trackStaffAction: vi.fn(), trackStaffActionRejected: vi.fn() }));

const { sendSummarySampleAction } = await import("@/app/admin/(app)/m/[merchant]/ringkasan-harian/actions");

function form() {
  const data = new FormData();
  data.set("recipient", "8f8c70d6-1c2b-471e-a1b8-b2b4a2a80181");
  data.set("nonce", "abcdefghijklmnop1234");
  return data;
}

describe("Kirim contoh", () => {
  beforeEach(() => state.queueSample.mockReset());

  it("checks access before it says anything about WhatsApp", async () => {
    state.allowed = false;
    await expect(sendSummarySampleAction("nostro", {}, form())).rejects.toBeInstanceOf(NotFound);
  });

  it("tells someone with access why the sample cannot go yet, and queues nothing", async () => {
    state.allowed = true;
    expect(await sendSummarySampleAction("nostro", {}, form())).toEqual({ error: "Belum bisa dikirim karena WhatsApp belum tersambung." });
    expect(state.queueSample).not.toHaveBeenCalled();
  });
});
