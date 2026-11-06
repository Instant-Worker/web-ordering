import { beforeEach, describe, expect, it, vi } from "vitest";

const redirect = vi.fn((path: string) => {
  throw new Error(`REDIRECT:${path}`);
});
const state = { user: { isPlatformAdmin: false, fullName: "Bayu", email: "b@x.id" }, merchants: [] as unknown[] };

vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next/link", () => ({ default: () => null }));
vi.mock("@/server/auth/session", () => ({
  requireUser: async () => state.user,
  getMerchantAccess: async () => state.merchants,
}));

const merchant = (slug: string) => ({ merchantId: slug, merchantSlug: slug, merchantName: slug });

describe("admin home", () => {
  beforeEach(() => {
    redirect.mockClear();
    state.user.isPlatformAdmin = false;
  });

  it("goes straight to Studio when the account has one merchant", async () => {
    state.merchants = [merchant("kedai")];
    const { default: Page } = await import("@/app/admin/(app)/page");
    await expect(Page()).rejects.toThrow("REDIRECT:/admin/m/kedai");
  });

  it("shows a picker for several merchants and a notice for none", async () => {
    const { default: Page } = await import("@/app/admin/(app)/page");
    state.merchants = [merchant("a"), merchant("b")];
    await expect(Page()).resolves.toBeTruthy();
    state.merchants = [];
    await expect(Page()).resolves.toBeTruthy();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("sends a platform admin to the console", async () => {
    state.user.isPlatformAdmin = true;
    const { default: Page } = await import("@/app/admin/(app)/page");
    await expect(Page()).rejects.toThrow("REDIRECT:/admin/platform");
  });
});
