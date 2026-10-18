import { hasPermission } from "@/server/auth/policy";

type Access = { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> };
type Scope = { storeIds: readonly string[] | null };

/**
 * Cashier names on these pages are for the owner (`staff.manage`) and for a store manager
 * (`shift.manage`) whose stores include that store; a manager of every store (`storeIds` null) sees
 * every name (#195). Anyone else with `report.read`, such as an accountant, sees "Kasir N".
 */
export function canSeeCashierName(access: Access, scope: Scope, storeId: string): boolean {
  if (hasPermission(access, "staff.manage")) return true;
  if (!hasPermission(access, "shift.manage")) return false;
  return scope.storeIds === null || scope.storeIds.includes(storeId);
}

/**
 * The same rule as `canSeeCashierName`, as the stores whose names `listFlaggedShifts` may return: all
 * of them (true), the stores the viewer manages, or none (false). The query applies it, so a name the
 * viewer may not see is never read.
 */
export function cashierNameStores(access: Access, scope: Scope): boolean | readonly string[] {
  if (hasPermission(access, "staff.manage")) return true;
  if (!hasPermission(access, "shift.manage")) return false;
  return scope.storeIds ?? true;
}

/** "Kasir 3": the same number on the list and the detail page (`cashierNumbers`). */
export const cashierLabel = (numbers: ReadonlyMap<string, number>, cashierId: string) => `Kasir ${numbers.get(cashierId) ?? ""}`.trim();

/** The name when the list carried it (the query decided), otherwise "Kasir N". */
export function cashierNamer(numbers: ReadonlyMap<string, number>) {
  return (shift: { cashierId: string; cashierName: string | null }) => shift.cashierName ?? cashierLabel(numbers, shift.cashierId);
}
