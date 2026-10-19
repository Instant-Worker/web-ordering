import { sql, type Expression, type ExpressionBuilder, type SqlBool } from "kysely";
import type { CrmConn, CrmTables } from "./db";
import { CrmError } from "./errors";

/**
 * The stores whose CRM data a staff member may see: null means every store of the merchant (an
 * owner, a member with no store limit, a platform admin). The app computes it from the membership;
 * CRM only reads it, since membership tables are outside the module (ADR-018).
 *
 * A limited staff member sees the customers who ordered at one of their stores, those customers'
 * points, vouchers and messages, their stores' orders, and reports built from those. Settings that
 * apply to every store (programme, tiers, voucher programmes, segments, templates, campaigns,
 * automations, offer rules) are read-only for them (ADR-019).
 */
export type StoreScope = readonly string[] | null;

export const LIMITED_TO_STORES = "Akun Anda hanya mengelola cabang tertentu";

/** Refuses a change to a setting that applies to every store. `what` names it, e.g. "voucher". */
export function requireAllStores(scope: StoreScope, what: string): void {
  if (scope) throw new CrmError(`${LIMITED_TO_STORES}, jadi tidak bisa mengubah ${what} untuk semua cabang.`, "store_scope");
}

export type CustomerEb = ExpressionBuilder<CrmTables & { c: CrmTables["crm_customers"] }, "c">;

/** Customer `c` has an order at one of the scope's stores. Always true for a null scope. */
export function customerInScope(scope: StoreScope) {
  return (eb: CustomerEb): Expression<SqlBool> => {
    if (!scope) return sql<SqlBool>`true`;
    if (scope.length === 0) return sql<SqlBool>`false`;
    return eb.exists(
      eb
        .selectFrom("crm_orders as so")
        .select(sql`1`.as("one"))
        .whereRef("so.merchant_id", "=", "c.merchant_id")
        .whereRef("so.customer_id", "=", "c.id")
        .where("so.store_id", "in", [...scope]),
    );
  };
}

/** Throws the usual "not found" when the customer is outside the scope, so staff learn nothing about them. */
export async function assertCustomerInScope(db: CrmConn, merchantId: string, customerId: string, scope: StoreScope): Promise<void> {
  if (!scope) return;
  const row = await db
    .selectFrom("crm_customers as c")
    .select("c.id")
    .where("c.merchant_id", "=", merchantId)
    .where("c.id", "=", customerId)
    .where(customerInScope(scope))
    .executeTakeFirst();
  if (!row) throw new CrmError("Pelanggan tidak ditemukan.", "not_found");
}

/**
 * A voucher programme a limited staff member may see and hand out: one for every store, or one that
 * is valid at one of their stores.
 */
export function programInScope(program: { storeIds: readonly string[] | null }, scope: StoreScope): boolean {
  if (!scope || !program.storeIds) return true;
  return program.storeIds.some((id) => scope.includes(id));
}

/** Checks that every id a form sent is one the merchant has (and, with a scope, one of its stores). */
export function checkKnownIds(ids: readonly string[] | null | undefined, known: ReadonlySet<string>, message: string): void {
  if (ids?.some((id) => !known.has(id))) throw new CrmError(message);
}

/** The stores a form may name: the merchant's stores, narrowed to the scope. */
export function storesInScope(merchantStoreIds: Iterable<string>, scope: StoreScope): Set<string> {
  const all = [...merchantStoreIds];
  return new Set(scope ? all.filter((id) => scope.includes(id)) : all);
}
