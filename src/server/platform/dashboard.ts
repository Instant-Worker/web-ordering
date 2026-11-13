import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { realOrder } from "@/server/order/test-orders";

/*
 * The numbers on the Servana Admin dashboard (ADM-01, ADR-114): merchants, stores, orders and sales from
 * Order's own tables. Payment gateway figures (live payments, gateway health) come from Servana Pay once
 * its admin API is wired (ADM-03/04); nothing here reads Pay.
 *
 * Sales are every real order that counts as a sale. Online sales are the payments a gateway settled
 * (`payments.integration_id` set, status `paid`), the base of the 2% commission (owner, 13 Nov 2026). Refunds
 * are not subtracted yet.
 */

const SALE_STATUSES = ["placed", "sent_to_pos", "pos_failed", "preparing", "ready", "completed"] as const;
const IN_PROGRESS = ["placed", "preparing", "ready"] as const;
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const DASHBOARD_LIST_LIMIT = 5;

export interface SalesWindow {
  orders: number;
  /** Rupiah, every real order that counts as a sale. */
  sales: number;
  /** Rupiah, payments a gateway settled in the window. */
  onlineSales: number;
  onlinePayments: number;
}

export interface DashboardMerchant {
  id: string;
  name: string;
  slug: string;
  orders7d: number;
  lastOrderAt: Date | null;
}

export interface ServanaDashboard {
  merchants: { active: number; suspended: number };
  stores: { active: number };
  ordersInProgress: number;
  today: SalesWindow;
  week: SalesWindow;
  topMerchants: DashboardMerchant[];
  /** Active merchants with no order in the last 7 days, oldest silence first. */
  quietMerchants: DashboardMerchant[];
}

/** Midnight of the current Jakarta calendar day, as an instant. */
export function startOfJakartaDay(now: Date): Date {
  const local = now.getTime() + WIB_OFFSET_MS;
  return new Date(Math.floor(local / DAY_MS) * DAY_MS - WIB_OFFSET_MS);
}

async function salesWindow(db: Kysely<DB>, since: Date): Promise<SalesWindow> {
  const [orders, online] = await Promise.all([
    db
      .selectFrom("orders as o")
      .select((eb) => [eb.fn.countAll<string>().as("n"), eb.fn.coalesce(eb.fn.sum<string>("o.grand_total"), sql<string>`0`).as("total")])
      .where("o.placed_at", ">=", since)
      .where("o.status", "in", SALE_STATUSES)
      .where(realOrder("o"))
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("payments as p")
      .innerJoin("orders as o", "o.id", "p.order_id")
      .select((eb) => [eb.fn.countAll<string>().as("n"), eb.fn.coalesce(eb.fn.sum<string>("p.amount"), sql<string>`0`).as("total")])
      .where("p.status", "=", "paid")
      .where("p.integration_id", "is not", null)
      .where("p.paid_at", ">=", since)
      .where(realOrder("o"))
      .executeTakeFirstOrThrow(),
  ]);
  return { orders: Number(orders.n), sales: Number(orders.total), onlineSales: Number(online.total), onlinePayments: Number(online.n) };
}

export async function servanaDashboard(db: Kysely<DB>, now = new Date()): Promise<ServanaDashboard> {
  const weekStart = new Date(now.getTime() - 7 * DAY_MS);
  const [merchants, stores, inProgress, today, week, perMerchant] = await Promise.all([
    db
      .selectFrom("merchants")
      .select(["status", (eb) => eb.fn.countAll<string>().as("n")])
      .where("deleted_at", "is", null)
      .groupBy("status")
      .execute(),
    db
      .selectFrom("stores as s")
      .innerJoin("merchants as m", "m.id", "s.merchant_id")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("s.deleted_at", "is", null)
      .where("s.is_active", "=", true)
      .where("m.deleted_at", "is", null)
      .where("m.status", "=", "active")
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("orders as o")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("o.status", "in", IN_PROGRESS)
      .where("o.placed_at", ">=", new Date(now.getTime() - DAY_MS))
      .where(realOrder("o"))
      .executeTakeFirstOrThrow(),
    salesWindow(db, startOfJakartaDay(now)),
    salesWindow(db, weekStart),
    db
      .selectFrom("merchants as m")
      .select((eb) => [
        "m.id",
        "m.name",
        "m.slug",
        eb
          .selectFrom("orders as o")
          .select((e) => e.fn.countAll<string>().as("n"))
          .whereRef("o.merchant_id", "=", "m.id")
          .where("o.placed_at", ">=", weekStart)
          .where("o.status", "in", SALE_STATUSES)
          .where(realOrder("o"))
          .as("orders_7d"),
        eb
          .selectFrom("orders as o")
          .select((e) => e.fn.max("o.placed_at").as("n"))
          .whereRef("o.merchant_id", "=", "m.id")
          .where(realOrder("o"))
          .as("last_order_at"),
      ])
      .where("m.deleted_at", "is", null)
      .where("m.status", "=", "active")
      .execute(),
  ]);
  const count = (status: string) => Number(merchants.find((m) => m.status === status)?.n ?? 0);
  const rows: DashboardMerchant[] = perMerchant.map((m) => ({
    id: m.id,
    name: m.name,
    slug: m.slug,
    orders7d: Number(m.orders_7d ?? 0),
    lastOrderAt: m.last_order_at ? new Date(m.last_order_at as string | Date) : null,
  }));
  const quiet = rows.filter((m) => m.orders7d === 0);
  return {
    merchants: { active: count("active"), suspended: count("suspended") },
    stores: { active: Number(stores.n) },
    ordersInProgress: Number(inProgress.n),
    today,
    week,
    topMerchants: rows
      .filter((m) => m.orders7d > 0)
      .sort((a, b) => b.orders7d - a.orders7d || a.name.localeCompare(b.name))
      .slice(0, DASHBOARD_LIST_LIMIT),
    // Never ordered first, then the longest silence; a merchant with no order at all sorts to the top.
    quietMerchants: quiet
      .sort((a, b) => (a.lastOrderAt?.getTime() ?? 0) - (b.lastOrderAt?.getTime() ?? 0) || a.name.localeCompare(b.name))
      .slice(0, DASHBOARD_LIST_LIMIT),
  };
}
