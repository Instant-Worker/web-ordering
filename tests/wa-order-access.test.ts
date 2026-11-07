import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFound("404");
  },
}));
const state: { permissions: string[]; reach: Set<string> | null } = { permissions: [], reach: null };
vi.mock("@/server/auth/session", () => ({
  requireMerchant: async () => ({ access: { merchantId: "m1", membershipId: "ms1", isPlatformAdmin: false, permissions: new Set(state.permissions) } }),
}));
vi.mock("@/server/stores/reach", () => ({ storeReach: async () => state.reach }));
const { requireWaOrderAccess, requireWaOrderWrite } = await import("@/app/admin/(app)/m/[merchant]/kak-servi/access");

/*
 * Order by WhatsApp, part d1 (ADR-090): who opens Pengaturan > WhatsApp and who may change it.
 */
describe("order WhatsApp page access", () => {
  beforeEach(() => {
    state.permissions = [];
    state.reach = null;
  });

  it("is a 404 without wa_order.manage, for the page and for the write", async () => {
    state.permissions = ["store.read", "store.write", "staff.manage", "report.read"];
    await expect(requireWaOrderAccess("nostro")).rejects.toBeInstanceOf(NotFound);
    await expect(requireWaOrderWrite("nostro")).rejects.toBeInstanceOf(NotFound);
  });

  it("opens for the permission and lets a person who reaches every branch write", async () => {
    state.permissions = ["wa_order.manage"];
    expect(await requireWaOrderAccess("nostro")).toMatchObject({ wholeMerchant: true, reach: null });
    expect(await requireWaOrderWrite("nostro")).toMatchObject({ wholeMerchant: true });
  });

  it("lets staff limited to some branches read, and refuses their write", async () => {
    state.permissions = ["wa_order.manage"];
    state.reach = new Set(["s1"]);
    expect(await requireWaOrderAccess("nostro")).toMatchObject({ wholeMerchant: false, reach: state.reach });
    await expect(requireWaOrderWrite("nostro")).rejects.toBeInstanceOf(NotFound);
  });
});
