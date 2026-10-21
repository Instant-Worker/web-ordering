/**
 * "Stempel terbanyak" must order by the number the column shows (#574 review, major 1).
 *
 * The sort option was relabelled for stamp mode but `listCustomers` still ordered by `points_balance`,
 * the cached balance that counts stamps past their date until the nightly sweep closes them. The screen
 * could then show a row with 0 live stamps above one with 2, under a header saying "Stempel terbanyak".
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer } from "@/server/crm/customers";
import { listCustomers } from "@/server/crm/customers";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

const NOW = new Date("2026-10-21T03:00:00Z");
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

describe.skipIf(!testDatabaseUrl)("sorting the customer list by live stamps", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let stale: string; // 3 cached stamps, all past their date -> 0 live
  let live: string; // 2 cached stamps, both live -> 2 live

  const customer = async (phone: string) => (await identifyCustomer(crm, menu.merchantId, { phone }, NOW))!.customerId;
  /** A live stamp lot, with the earn transaction the schema requires. */
  const lot = async (customerId: string, points: number, expiresAt: Date) => {
    const earn = await crm
      .insertInto("crm_point_transactions")
      .values({
        id: randomUUID(),
        merchant_id: menu.merchantId,
        customer_id: customerId,
        kind: "earn",
        points,
        idempotency_key: `earn:${randomUUID()}`,
      } as never)
      .returning("id")
      .executeTakeFirstOrThrow();
    await crm
      .insertInto("crm_point_lots")
      .values({
        id: randomUUID(),
        merchant_id: menu.merchantId,
        customer_id: customerId,
        earn_transaction_id: earn.id,
        points_earned: points,
        points_remaining: points,
        expires_at: expiresAt,
      } as never)
      .execute();
  };

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro-sort");
    stale = await customer("+6281234500001");
    live = await customer("+6281234500002");
    // The cached balance disagrees with the live lots in both directions: that is the whole point.
    await crm.updateTable("crm_customers").set({ points_balance: 3 }).where("id", "=", stale).execute();
    await crm.updateTable("crm_customers").set({ points_balance: 2 }).where("id", "=", live).execute();
    await lot(stale, 3, days(-5));
    await lot(live, 2, days(10));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("orders by the live count, not the cached balance", async () => {
    const byStamps = await listCustomers(crm, menu.merchantId, { sort: "stamps", now: NOW, pageSize: 50 });
    expect(byStamps.items.map((c) => c.id).slice(0, 2)).toEqual([live, stale]);
  });

  it("still orders by the cached balance when the caller asks for points", async () => {
    // The points screens keep their own meaning; only stamp mode switches to the live count.
    const byPoints = await listCustomers(crm, menu.merchantId, { sort: "points", now: NOW, pageSize: 50 });
    expect(byPoints.items.map((c) => c.id).slice(0, 2)).toEqual([stale, live]);
  });

  it("counts only lots that have not expired", async () => {
    // A second live lot changes the order, which proves the sum is per customer and time-bounded.
    await lot(stale, 5, days(30));
    const byStamps = await listCustomers(crm, menu.merchantId, { sort: "stamps", now: NOW, pageSize: 50 });
    expect(byStamps.items.map((c) => c.id).slice(0, 2)).toEqual([stale, live]);
  });
});
