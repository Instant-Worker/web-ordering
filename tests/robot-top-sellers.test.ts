import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { topSellerDishIds } = await import("@/server/robot/top-sellers");

/* The best sellers behind Kak Servi's quick chips (ROB-11, #1108). Runs only with TEST_DATABASE_URL=postgres://... npm test */
describe.skipIf(!testDatabaseUrl)("top sellers against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const NOW = new Date("2026-11-08T05:00:00Z");
  const days = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
  let orderNo = 0;

  const order = async (m: Menu, lines: { dish: string; qty?: number }[], extra: { storeIndex?: number; status?: string; payment?: string; test?: boolean; at?: Date } = {}) => {
    const row = await db
      .insertInto("orders")
      .values({
        merchant_id: m.merchantId,
        store_id: m.storeIds[extra.storeIndex ?? 0]!,
        channel: "takeaway",
        order_no: `T-${++orderNo}`,
        business_date: "2026-11-07",
        rounding_mode: "none",
        status: extra.status ?? "placed",
        payment_status: extra.payment ?? "paid",
        grand_total: 10_000,
        is_test: extra.test ?? false,
        test_expires_at: extra.test ? days(-1) : null,
        placed_at: extra.at ?? days(1),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const line of lines) {
      await db
        .insertInto("order_items")
        .values({ order_id: row.id, dish_id: m.dishes[line.dish]!.id, name_snapshot: line.dish, qty: line.qty ?? 1, unit_price: 10_000, line_total: 10_000 * (line.qty ?? 1) })
        .execute();
    }
  };
  const times = async (n: number, m: Menu, lines: { dish: string; qty?: number }[], extra: Parameters<typeof order>[2] = {}) => {
    for (let i = 0; i < n; i++) await order(m, lines, extra);
  };

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "top-a");
    b = await seedMerchant(db, "top-b");
    await times(5, a, [{ dish: "Kopi Susu", qty: 2 }]);
    await times(4, a, [{ dish: "Americano" }]);
    await times(3, a, [{ dish: "Croissant" }]);
    await times(2, a, [{ dish: "Cappuccino", qty: 9 }]); // too few orders, however many cups
    await times(6, a, [{ dish: "Matcha Latte" }], { test: true });
    await times(6, a, [{ dish: "Banana Bread" }], { status: "cancelled" });
    await times(6, a, [{ dish: "Kentang Goreng" }], { payment: "unpaid" });
    await times(6, a, [{ dish: "Es Teh Lemon" }], { at: days(40) });
    await times(6, a, [{ dish: "Pain au Chocolat" }], { storeIndex: 1 });
    await times(6, b, [{ dish: "Kopi Susu" }]);
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("lists the dishes sold most in the last 30 days, best first", async () => {
    const ids = await topSellerDishIds(db, a.merchantId, a.storeIds[0]!, NOW);
    expect(ids).toEqual([a.dishes["Kopi Susu"]!.id, a.dishes["Americano"]!.id, a.dishes["Croissant"]!.id]);
  });
  it("leaves out test, cancelled, unpaid and old orders, and a dish with too few orders", async () => {
    const ids = await topSellerDishIds(db, a.merchantId, a.storeIds[0]!, NOW);
    for (const name of ["Matcha Latte", "Banana Bread", "Kentang Goreng", "Es Teh Lemon", "Cappuccino"]) expect(ids).not.toContain(a.dishes[name]!.id);
  });
  it("counts each branch on its own and each merchant on its own", async () => {
    if (a.storeIds.length > 1) expect(await topSellerDishIds(db, a.merchantId, a.storeIds[1]!, NOW)).toEqual([a.dishes["Pain au Chocolat"]!.id]);
    expect(await topSellerDishIds(db, b.merchantId, b.storeIds[0]!, NOW)).toEqual([b.dishes["Kopi Susu"]!.id]);
    expect(await topSellerDishIds(db, b.merchantId, a.storeIds[0]!, NOW)).toEqual([]);
  });
});
