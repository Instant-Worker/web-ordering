import { describe, expect, it, vi } from "vitest";

const redirected: string[] = [];
vi.mock("next/navigation", () => ({
  permanentRedirect: (to: string) => {
    redirected.push(to);
    throw new Error("NEXT_REDIRECT");
  },
}));

const { default: OrderWaMoved } = await import("@/app/admin/(app)/m/[merchant]/order-wa/page");

describe("old Order WhatsApp address (ROB-01)", () => {
  it("redirects to the Kak Servi menu of the same merchant", async () => {
    await expect(OrderWaMoved({ params: Promise.resolve({ merchant: "nostro" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected).toEqual(["/admin/m/nostro/kak-servi"]);
  });
});
