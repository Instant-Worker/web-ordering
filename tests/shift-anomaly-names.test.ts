import { describe, expect, it } from "vitest";
import { canSeeCashierName, cashierLabel, cashierNamer, cashierNameStores } from "@/app/admin/(app)/m/[merchant]/anomalies/names";

const owner = { permissions: new Set(["report.read", "staff.manage"]) };
// The starter role "Manajer toko" (src/server/staff/roles.ts): reports and shifts, not staff.
const manager = { permissions: new Set(["report.read", "shift.manage", "store.write"]) };
const accountant = { permissions: new Set(["report.read"]) };

describe("who sees a cashier's name on the shift pages", () => {
  it("shows names to the owner and to a manager of that store, every store included (#195)", () => {
    expect(canSeeCashierName(owner, { storeIds: null }, "tebet")).toBe(true);
    expect(canSeeCashierName({ isPlatformAdmin: true, permissions: new Set() }, { storeIds: null }, "tebet")).toBe(true);
    expect(canSeeCashierName(manager, { storeIds: null }, "tebet")).toBe(true);
    expect(canSeeCashierName(manager, { storeIds: ["blokm"] }, "blokm")).toBe(true);
    expect(canSeeCashierName(manager, { storeIds: ["blokm"] }, "tebet")).toBe(false);
  });

  it("hides names from someone who only reads reports, across every store or one", () => {
    expect(canSeeCashierName(accountant, { storeIds: null }, "tebet")).toBe(false);
    expect(canSeeCashierName(accountant, { storeIds: ["tebet"] }, "tebet")).toBe(false);
  });

  it("asks the query for the same stores", () => {
    expect(cashierNameStores(owner, { storeIds: ["blokm"] })).toBe(true);
    expect(cashierNameStores(manager, { storeIds: null })).toBe(true);
    expect(cashierNameStores(manager, { storeIds: ["blokm"] })).toEqual(["blokm"]);
    expect(cashierNameStores(accountant, { storeIds: null })).toBe(false);
    expect(cashierNameStores(accountant, { storeIds: ["tebet"] })).toBe(false);
  });

  it("shows the name the list carried, or the stable number shared with the detail page", () => {
    const numbers = new Map([["c1", 4], ["c2", 7]]);
    const name = cashierNamer(numbers);
    expect(name({ cashierId: "c2", cashierName: "Rina" })).toBe("Rina");
    expect(name({ cashierId: "c2", cashierName: null })).toBe("Kasir 7");
    expect(name({ cashierId: "c1", cashierName: null })).toBe(cashierLabel(numbers, "c1"));
    expect(cashierLabel(numbers, "unknown")).toBe("Kasir");
  });
});
