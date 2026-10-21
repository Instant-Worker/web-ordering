import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #552: "Jual di cabang ini" has committed by the time the branch's POS menu push is queued. A push that
 * could not be queued must not read as a plain "Tersimpan": staff are told to send the menu again.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const state = vi.hoisted(() => ({ menuPush: "queued" as "queued" | "none" | "failed" | null, sell: vi.fn(), redirect: vi.fn() }));

vi.mock("next/navigation", () => ({ redirect: state.redirect, notFound: vi.fn() }));
vi.mock("@/server/auth/session", () => ({
  requireMerchant: vi.fn(async () => ({
    user: { userId: "u1", fullName: "Pemilik" },
    access: { merchantId: "m1", membershipId: null, permissions: new Set(["menu.read", "menu.write"]) },
  })),
}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/telemetry/staff", () => ({
  aiAssistEnabled: () => false,
  trackAiUse: vi.fn(),
  trackStaffAction: vi.fn(),
  trackStaffActionDenied: vi.fn(),
  trackStaffActionRejected: vi.fn(),
}));
vi.mock("@/server/menu/not-sold", () => ({
  SELL_AT_STORE_PERMISSION: "menu.write",
  sellDishAtStore: async (...args: unknown[]) => {
    state.sell(...args);
    return { changed: state.menuPush !== null, menuPush: state.menuPush };
  },
}));

const { sellAtStoreAction } = await import("@/app/admin/(app)/m/[merchant]/menu/actions");
const { SELL_PUSH_FAILED, SELL_PUSH_FAILED_PARAM } = await import("@/lib/menu/not-sold");

const dish = "a7d3c1e2-0000-4000-8000-000000000001";
const store = "a7d3c1e2-0000-4000-8000-000000000002";

describe("Jual di cabang ini (#552)", () => {
  beforeEach(() => {
    state.sell.mockReset();
    state.redirect.mockReset();
  });

  it("says the POS menu was not sent when its push could not be queued", async () => {
    state.menuPush = "failed";
    const result = await sellAtStoreAction("nostro", dish, store);
    expect(state.sell).toHaveBeenCalledOnce();
    expect(result.error).toBeUndefined();
    // The button's row is gone after the save, so the editor says it, from the URL.
    expect(state.redirect).toHaveBeenCalledWith(`/admin/m/nostro/menu/${dish}?${SELL_PUSH_FAILED_PARAM}`);
  });

  it("is said by the item editor when the URL asks for it", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx", "utf8");
    expect(page).toMatch(/pushFailed && \(\s*<p className="studio-notice" data-tone="warning" role="status">\s*\{SELL_PUSH_FAILED\}/);
    expect(SELL_PUSH_FAILED_PARAM).toBe("pos=belum-terkirim");
    expect(SELL_PUSH_FAILED).toMatch(/^Item sudah dijual di cabang ini, tetapi menu POS belum terkirim\./);
    expect(page).toContain('pos === "belum-terkirim"');
  });

  it("is a plain save when the push was queued, the branch has no POS, or nothing changed", async () => {
    for (const menuPush of ["queued", "none", null] as const) {
      state.menuPush = menuPush;
      const result = await sellAtStoreAction("nostro", dish, store);
      expect(result.saved, String(menuPush)).toBeTypeOf("number");
      expect(state.redirect, String(menuPush)).not.toHaveBeenCalled();
    }
  });
});
