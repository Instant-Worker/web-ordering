import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const state = vi.hoisted(() => ({
  allowed: true,
  calls: [] as unknown[][],
  outcome: "deleted" as "deleted" | "deactivated",
  fail: null as Error | null,
  tracked: [] as string[],
}));
vi.mock("@/server/auth/session", () => ({ requireMerchant: async () => ({ access: { merchantId: "m1", membershipId: "ms1" } }) }));
vi.mock("@/server/auth/policy", () => ({ hasPermission: (_a: unknown, permission: string) => state.allowed && permission === "device.manage" }));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/server/telemetry/staff", () => ({
  trackStaffAction: (_s: string, action: string) => void state.tracked.push(`ok:${action}`),
  trackStaffActionDenied: (action: string) => void state.tracked.push(`denied:${action}`),
  trackStaffActionRejected: (action: string) => void state.tracked.push(`rejected:${action}`),
}));
vi.mock("@/server/stores/devices", () => ({ DeviceConfigError: class DeviceConfigError extends Error {} }));
vi.mock("@/server/stores/access", () => ({ StoreAccessError: class StoreAccessError extends Error {} }));
vi.mock("@/server/stores/print-stations", () => ({
  savePrintStation: async (...args: unknown[]) => {
    state.calls.push(["save", args[1], args[2]]);
    if (state.fail) throw state.fail;
    return "s1";
  },
  removePrintStation: async (...args: unknown[]) => {
    state.calls.push(["remove", args[1], args[2], args[3]]);
    return state.outcome;
  },
  setStationRoutes: async (...args: unknown[]) => {
    state.calls.push(["routes", args[1], args[2], args[3], args[4], args[5]]);
  },
}));

const actions = await import("../src/app/admin/(app)/m/[merchant]/stores/[storeId]/station/actions");
const { DeviceConfigError } = await import("@/server/stores/devices");
const form = (entries: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) for (const item of Array.isArray(v) ? v : [v]) f.append(k, item);
  return f;
};

describe("print station actions (KSR-02 UI)", () => {
  beforeEach(() => {
    state.allowed = true;
    state.calls = [];
    state.fail = null;
    state.tracked = [];
    state.outcome = "deleted";
  });

  it("refuses every station change without device.manage, before touching the service", async () => {
    state.allowed = false;
    const save = await actions.saveStationAction("nostro", {}, form({ storeId: "x", name: "Bar" }));
    const remove = await actions.removeStationAction("nostro", {}, form({ storeId: "x", stationId: "y" }));
    const routes = await actions.stationRoutesAction("nostro", {}, form({ storeId: "x", stationId: "y" }));
    for (const r of [save, remove, routes]) expect(r.error).toMatch(/tidak punya izin/);
    expect(state.calls).toEqual([]);
    expect(state.tracked).toEqual(["denied:print_station_saved", "denied:print_station_removed", "denied:print_station_routes_saved"]);
  });

  it("adds a station when there is no stationId, and renames when there is one", async () => {
    expect((await actions.saveStationAction("nostro", {}, form({ storeId: "st", name: "Bar" }))).saved).toBeTruthy();
    await actions.saveStationAction("nostro", {}, form({ storeId: "st", stationId: "s9", name: "Bar atas" }));
    expect(state.calls[0]).toEqual(["save", { merchantId: "m1", membershipId: "ms1" }, { id: null, storeId: "st", name: "Bar" }]);
    expect(state.calls[1]![2]).toEqual({ id: "s9", storeId: "st", name: "Bar atas" });
  });

  it("shows a refused name on the form instead of throwing", async () => {
    state.fail = new DeviceConfigError("Nama station ini sudah dipakai di toko ini.");
    const result = await actions.saveStationAction("nostro", {}, form({ storeId: "st", name: "Bar" }));
    expect(result).toEqual({ error: "Nama station ini sudah dipakai di toko ini." });
    expect(state.tracked).toEqual(["rejected:print_station_saved"]);
  });

  it("does not hide an unexpected failure", async () => {
    state.fail = new Error("db down");
    await expect(actions.saveStationAction("nostro", {}, form({ storeId: "st", name: "Bar" }))).rejects.toThrow("db down");
  });

  it("saves the categories and the item exceptions of one station", async () => {
    const result = await actions.stationRoutesAction("nostro", {}, form({ storeId: "st", stationId: "s1", categoryIds: ["c1", "c2"], dishIds: ["d1"] }));
    expect(state.calls[0]).toEqual(["routes", { merchantId: "m1", membershipId: "ms1" }, "st", "s1", ["c1", "c2"], ["d1"]]);
    expect(result.notice).toMatch(/pesanan berikutnya/);
    await actions.stationRoutesAction("nostro", {}, form({ storeId: "st", stationId: "s1" }));
    expect(state.calls[1]!.slice(4)).toEqual([[], []]);
  });

  it("tells whether the station was deleted or only switched off", async () => {
    expect((await actions.removeStationAction("nostro", {}, form({ storeId: "st", stationId: "s1" }))).notice).toBe("Station dihapus.");
    state.outcome = "deactivated";
    expect((await actions.removeStationAction("nostro", {}, form({ storeId: "st", stationId: "s1" }))).notice).toMatch(/dinonaktifkan/);
  });
});
