import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const calls = vi.hoisted(() => ({ base: null as string | null, made: [] as string[] }));
vi.mock("../src/app/admin/(app)/m/[merchant]/order-base-url", () => ({ orderBaseUrl: async () => calls.base }));
vi.mock("@/server/auth/session", () => ({ requireMerchant: async () => ({ access: { merchantId: "m", membershipId: "ms", merchantSlug: "nostro-cafe", permissions: new Set(["device.manage"]) } }) }));
vi.mock("@/server/auth/policy", () => ({ hasPermission: () => true }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/telemetry/staff", () => ({ trackStaffAction: () => {}, trackStaffActionDenied: () => {}, trackStaffActionRejected: () => {} }));
vi.mock("@/server/stores/devices", () => ({ DeviceConfigError: class extends Error {} }));
vi.mock("@/server/order/queue-screens", () => ({
  QueueScreenError: class extends Error {},
  queueScreenUrl: (base: string, slug: string, code: string, token: string) => `${base}/order/${slug}/antrean/${code}?k=${token}`,
  createQueueScreen: async () => (calls.made.push("create"), { token: "t1", storeCode: "TBT", name: "Layar" }),
  rotateQueueScreen: async () => (calls.made.push("rotate"), { token: "t2", storeCode: "TBT", name: "Layar" }),
  revokeQueueScreen: async () => void calls.made.push("revoke"),
}));

const actions = await import("../src/app/admin/(app)/m/[merchant]/stores/[storeId]/devices/actions");
const form = (entries: Record<string, string>) => Object.entries(entries).reduce((f, [k, v]) => (f.set(k, v), f), new FormData());

describe("queue screen actions without a public order address (production, no ORDER_BASE_URL)", () => {
  beforeEach(() => {
    calls.base = null;
    calls.made = [];
  });

  it("still revokes a screen, so staff can always cut a leaked token", async () => {
    const result = await actions.revokeQueueScreenAction("nostro-cafe", {}, form({ screenId: "s" }));
    expect(result.error).toBeUndefined();
    expect(result.saved).toBeTruthy();
    expect(calls.made).toEqual(["revoke"]);
  });

  it("refuses to create or rotate, before changing anything, because it could not show a link", async () => {
    expect((await actions.createQueueScreenAction("nostro-cafe", {}, form({ storeId: "x", name: "Layar" }))).error).toMatch(/ORDER_BASE_URL/);
    expect((await actions.rotateQueueScreenAction("nostro-cafe", {}, form({ screenId: "s" }))).error).toMatch(/ORDER_BASE_URL/);
    expect(calls.made).toEqual([]);
  });

  it("creates and rotates with the public address when it is set", async () => {
    calls.base = "https://pesan.nostro.id";
    expect((await actions.createQueueScreenAction("nostro-cafe", {}, form({ storeId: "x", name: "Layar" }))).link?.url).toBe("https://pesan.nostro.id/order/nostro-cafe/antrean/TBT?k=t1");
    expect((await actions.rotateQueueScreenAction("nostro-cafe", {}, form({ screenId: "s" }))).link?.url).toContain("?k=t2");
  });
});
