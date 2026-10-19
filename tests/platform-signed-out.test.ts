import { beforeEach, describe, expect, it, vi } from "vitest";

let path = "";
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(path ? { "x-servana-path": path } : {}),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));

const { requirePlatformAdmin, requireUser } = await import("@/server/auth/session");

describe("a signed-out visitor", () => {
  beforeEach(() => {
    path = "";
  });

  // #508, R-PLT-1-01: the console is a 404, not a redirect that shows it exists.
  it("gets a 404 from the platform console, while the rest of Studio sends them to the login page", async () => {
    path = "/admin/platform";
    await expect(requirePlatformAdmin()).rejects.toThrow("NEXT_NOT_FOUND");
    path = "";
    await expect(requireUser()).rejects.toThrow("NEXT_REDIRECT /admin/login");
  });

  // #501, R-STU-14-06: a link from the daily summary opens its page once signed in.
  it("is sent to the login page with the merchant page to come back to, and only such a page", async () => {
    path = "/admin/m/grup-qa-dua/sales?from=2026-10-19&to=2026-10-19";
    await expect(requireUser()).rejects.toThrow(`NEXT_REDIRECT /admin/login?next=${encodeURIComponent(path)}`);
    path = "/admin/platform/people";
    await expect(requireUser()).rejects.toThrow(/^NEXT_REDIRECT \/admin\/login$/);
  });
});
