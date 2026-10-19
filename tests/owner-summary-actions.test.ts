import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const state = vi.hoisted(() => ({ allowed: false, canManageAll: true, ready: false, queueSample: vi.fn() }));

class NotFound extends Error {}

vi.mock("@/app/admin/(app)/m/[merchant]/ringkasan-harian/access", () => ({
  requireSummaryAccess: vi.fn(async () => {
    if (!state.allowed) throw new NotFound("NEXT_NOT_FOUND");
    return {
      user: { fullName: "Akuntan" },
      access: { merchantId: "m1", membershipId: "a7d3c1e2-0000-4000-8000-000000000001", permissions: new Set(["report.read"]) },
      actor: { membershipId: "a7d3c1e2-0000-4000-8000-000000000001", canManageAll: state.canManageAll },
    };
  }),
}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/crm/messaging", () => ({ configuredSender: vi.fn() }));
vi.mock("@/server/owner-summary/job", () => ({ queueSample: state.queueSample, dispatchOwnerSummaryMessages: vi.fn() }));
vi.mock("@/server/owner-summary/preview", () => ({
  // WhatsApp is not connected in these tests.
  whatsAppConnection: () => ({ mode: "off", connected: false }),
  sampleBlockedReason: () => (state.ready ? null : "Belum bisa dikirim karena WhatsApp belum tersambung."),
  summaryPreview: vi.fn(async () => ({})),
}));
vi.mock("@/server/telemetry/staff", () => ({ trackStaffAction: vi.fn(), trackStaffActionRejected: vi.fn() }));

const { addSummaryRecipientAction, saveSummarySettingAction, sendSummarySampleAction } = await import("@/app/admin/(app)/m/[merchant]/ringkasan-harian/actions");

function form() {
  const data = new FormData();
  data.set("recipient", "8f8c70d6-1c2b-471e-a1b8-b2b4a2a80181");
  data.set("nonce", "abcdefghijklmnop1234");
  return data;
}

describe("Kirim contoh", () => {
  beforeEach(() => {
    state.queueSample.mockReset();
    state.canManageAll = true;
  });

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

describe("report.read alone (#247, QA-153-09)", () => {
  beforeEach(() => {
    state.allowed = true;
    state.canManageAll = false;
  });

  it("is refused by the server, not only by a hidden button", async () => {
    const setting = new FormData();
    setting.set("enabled", "on");
    setting.set("sendTime", "22:00");
    expect(await saveSummarySettingAction("nostro", {}, setting)).toEqual({ error: expect.stringMatching(/^Hanya owner/) });
    const number = new FormData();
    number.set("name", "Teman");
    number.set("phone", "0812-3456-7890");
    expect(await addSummaryRecipientAction("nostro", {}, number)).toEqual({ error: expect.stringMatching(/^Hanya owner/) });
    expect(state.queueSample).not.toHaveBeenCalled();
  });

  it("sends a sample only to their own confirmed number (#259)", async () => {
    // Past the WhatsApp check, the sample is queued only for the actor's own number.
    state.ready = true;
    state.queueSample.mockResolvedValueOnce(null);
    expect(await sendSummarySampleAction("nostro", {}, form())).toEqual({
      error: "Contoh hanya bisa dikirim ke nomor Anda sendiri yang sudah setuju.",
      field: "recipient",
    });
    expect(state.queueSample).toHaveBeenCalledWith(
      {},
      "m1",
      "8f8c70d6-1c2b-471e-a1b8-b2b4a2a80181",
      undefined,
      "abcdefghijklmnop1234",
      expect.any(Date),
      "a7d3c1e2-0000-4000-8000-000000000001",
    );
    state.ready = false;
  });
});
