import { describe, expect, it } from "vitest";
import { canSeeCashierName, cashierNamer } from "@/app/admin/(app)/m/[merchant]/anomalies/names";

const owner = { permissions: new Set(["report.read", "staff.manage"]) };
const reporter = { permissions: new Set(["report.read"]) };
const shifts = [
  { cashierId: "c2", cashierName: "Rina", storeId: "tebet" },
  { cashierId: "c1", cashierName: "Agus", storeId: "blokm" },
  { cashierId: "c2", cashierName: "Rina", storeId: "tebet" },
];

describe("who sees a cashier's name on the shift pages", () => {
  it("shows names to the owner and to the manager of that store only", () => {
    expect(canSeeCashierName(owner, { storeIds: null }, "tebet")).toBe(true);
    expect(canSeeCashierName({ isPlatformAdmin: true, permissions: new Set() }, { storeIds: null }, "tebet")).toBe(true);
    expect(canSeeCashierName(reporter, { storeIds: ["blokm"] }, "blokm")).toBe(true);
    expect(canSeeCashierName(reporter, { storeIds: ["blokm"] }, "tebet")).toBe(false);
    expect(canSeeCashierName(reporter, { storeIds: null }, "tebet")).toBe(false);
  });

  it("numbers hidden cashiers so one cashier keeps one number", () => {
    const name = cashierNamer(reporter, { storeIds: null }, shifts);
    expect(shifts.map(name)).toEqual(["Kasir 2", "Kasir 1", "Kasir 2"]);
    expect(shifts.map(cashierNamer(owner, { storeIds: null }, shifts))).toEqual(["Rina", "Agus", "Rina"]);
  });

  it("falls back to the number when the list came without names", () => {
    const unnamed = shifts.map((s) => ({ ...s, cashierName: null }));
    expect(unnamed.map(cashierNamer(owner, { storeIds: null }, unnamed))).toEqual(["Kasir 2", "Kasir 1", "Kasir 2"]);
  });
});
