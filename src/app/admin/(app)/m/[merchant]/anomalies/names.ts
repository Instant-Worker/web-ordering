import { hasPermission } from "@/server/auth/policy";

/**
 * Cashier names on these pages are for the owner (`staff.manage`) and the manager of that store (staff
 * limited to it). Anyone else with `report.read` across the merchant sees "Kasir 1", "Kasir 2": the
 * numbers follow the cashier ids shown, so one cashier keeps one number on the page.
 */
export function canSeeCashierName(
  access: { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> },
  scope: { storeIds: readonly string[] | null },
  storeId: string,
): boolean {
  return hasPermission(access, "staff.manage") || (scope.storeIds !== null && scope.storeIds.includes(storeId));
}

export function cashierNamer(
  access: { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> },
  scope: { storeIds: readonly string[] | null },
  shifts: readonly { cashierId: string; cashierName: string | null; storeId: string }[],
) {
  const ids = [...new Set(shifts.map((s) => s.cashierId))].sort();
  const number = (cashierId: string) => `Kasir ${ids.indexOf(cashierId) + 1}`;
  return (shift: { cashierId: string; cashierName: string | null; storeId: string }) =>
    canSeeCashierName(access, scope, shift.storeId) ? (shift.cashierName ?? number(shift.cashierId)) : number(shift.cashierId);
}
