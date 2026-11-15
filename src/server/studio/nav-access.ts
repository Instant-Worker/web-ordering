import { studioNavGroups } from "@/lib/studio/nav";
import { hasPermission } from "@/server/auth/policy";
import { stockPageAccess } from "@/server/menu/stock-access";

type Access = Parameters<typeof hasPermission>[0];

/**
 * The Studio navigation for one login, exactly as the merchant layout builds it: each section by its
 * permission, Stok by stockPageAccess (so a Kasir with only `menu.availability` sees it for the Habis
 * switches), the WhatsApp summary by `summary` (summaryAllowed), "Refund menunggu" by `pendingRefunds`
 * (countPendingRefunds, #366). One function, so a test of the
 * layout's wiring is a test of this (review of #264).
 */
export function studioNavFor(base: string, access: Access, options: { summary: boolean; pendingRefunds?: number; agent?: boolean }) {
  return studioNavGroups(base, (permission) => hasPermission(access, permission), {
    summary: options.summary,
    pendingRefunds: options.pendingRefunds,
    agent: options.agent,
    stock: Boolean(stockPageAccess(access)),
  });
}
