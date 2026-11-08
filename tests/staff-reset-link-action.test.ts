import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const state = vi.hoisted(() => ({
  allowed: true,
  fail: null as Error | null,
  calls: [] as unknown[][],
  tracked: [] as string[],
  emailed: 0,
}));
vi.mock("@/server/auth/session", () => ({ requireMerchant: async () => ({ access: { merchantId: "m1", membershipId: "ms1", merchantName: "Nostro" } }) }));
vi.mock("@/server/auth/policy", () => ({ hasPermission: (_a: unknown, permission: string) => state.allowed && permission === "staff.manage" }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/crm/providers", () => ({ configuredSender: () => ({}) }));
vi.mock("@/server/auth/tokens", () => ({ hashSessionToken: (t: string) => t }));
vi.mock("@/server/staff/invite-email", () => ({ sendInviteEmail: async () => void state.emailed++ }));
vi.mock("@/server/telemetry/staff", () => ({
  trackStaffAction: (_s: string, action: string) => void state.tracked.push(`ok:${action}`),
  trackStaffActionDenied: (action: string) => void state.tracked.push(`denied:${action}`),
  trackStaffActionRejected: (action: string) => void state.tracked.push(`rejected:${action}`),
}));
vi.mock("@/server/staff/staff", () => {
  class StaffError extends Error {}
  return {
    StaffError,
    createStaffPasswordResetLink: async (...args: unknown[]) => {
      state.calls.push(args.slice(1));
      if (state.fail) throw state.fail;
      return { token: "tok123", expiresAt: new Date("2026-11-08T12:00:00.000Z"), email: "rina@contoh.com", fullName: "Rina" };
    },
  };
});

const actions = await import("../src/app/admin/(app)/m/[merchant]/staff/actions");
const { StaffError } = await import("@/server/staff/staff");
const form = (membershipId: string) => {
  const f = new FormData();
  f.set("membershipId", membershipId);
  return f;
};

describe("resetLinkAction (KSR-12 UI)", () => {
  beforeEach(() => {
    state.allowed = true;
    state.fail = null;
    state.calls = [];
    state.tracked = [];
    state.emailed = 0;
  });

  it("needs staff.manage and does not reach the service without it", async () => {
    state.allowed = false;
    const result = await actions.resetLinkAction("nostro", {}, form("ms2"));
    expect(result.error).toMatch(/tidak punya izin/);
    expect(result.link).toBeUndefined();
    expect(state.calls).toEqual([]);
    expect(state.tracked).toEqual(["denied:staff_reset_link_created"]);
  });

  it("hands back the link once and sends nothing by email", async () => {
    const result = await actions.resetLinkAction("nostro", {}, form("ms2"));
    expect(result.link).toEqual({ path: "/admin/reset/tok123", email: "rina@contoh.com", expiresAt: "2026-11-08T12:00:00.000Z" });
    expect(result.emailed).toBeUndefined();
    expect(state.emailed).toBe(0);
    expect(state.calls[0]).toEqual([{ merchantId: "m1", membershipId: "ms1" }, "ms2"]);
    expect(state.tracked).toEqual(["ok:staff_reset_link_created"]);
  });

  it("shows the rule that refused it, such as the hourly limit or an account used elsewhere", async () => {
    state.fail = new StaffError("Terlalu banyak link ganti password dalam satu jam. Coba lagi nanti.");
    const result = await actions.resetLinkAction("nostro", {}, form("ms2"));
    expect(result).toEqual({ error: "Terlalu banyak link ganti password dalam satu jam. Coba lagi nanti." });
    expect(state.tracked).toEqual(["rejected:staff_reset_link_created"]);
  });
});
