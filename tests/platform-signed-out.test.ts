import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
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

// #508, R-PLT-1-01: the console is a 404 for a signed-out visitor, not a redirect that shows it exists.
describe("platform console for a signed-out visitor", () => {
  it("answers 404, while the rest of Studio still sends them to the login page", async () => {
    await expect(requirePlatformAdmin()).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(requireUser()).rejects.toThrow("NEXT_REDIRECT /admin/login");
  });
});
