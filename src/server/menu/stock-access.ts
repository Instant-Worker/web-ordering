import { hasPermission } from "@/server/auth/policy";

type Access = Parameters<typeof hasPermission>[0];

/**
 * What a login may do on the Stok page (review of #205). Counting stock needs `stock.manage`; the
 * "Habis" switches are an availability change, so `menu.availability` alone (the starter Kasir and
 * Dapur roles) opens the page with only those switches. Null: the page is not for this login.
 */
export function stockPageAccess(access: Access): { stock: boolean; soldOut: boolean } | null {
  const stock = hasPermission(access, "stock.manage");
  const soldOut = hasPermission(access, "menu.availability");
  return stock || soldOut ? { stock, soldOut } : null;
}
