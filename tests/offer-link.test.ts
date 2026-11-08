import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { parseGuestOrderInput, placeGuestOrder } = await import("@/server/order/place");
const { applyOrderToCrm } = await import("@/server/crm-bridge");

/*
 * ORD2-18b-2 against PostgreSQL, from the order being placed to it completing: the accepted offers sent with the
 * order are tied to it, credited once per dish, and freed when the order never happened.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;

describe.skipIf(!testDatabaseUrl)("offers credited to the order they were sent with", () => {
  let db: Kysely<DB>;
  let dishId = "";

  const accepted = async () =>
    (
      await db
        .insertInto("crm_offer_impressions")
        .values({ merchant_id: MERCHANT, reco_source: "popular", store_id: STORE, placement: "cart", dish_id: dishId, outcome: "accepted", shown_at: NOON })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  const place = async (offerImpressionIds: string[], robotArmAssignmentId?: string, viaRobot?: boolean) =>
    (await placeGuestOrder(
      db,
      "nostro-cafe",
      TAKEAWAY,
      parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: [{ dishId, qty: 1, note: null, options: [] }], customerName: "Sari", expectedGrandTotal: 25_000, offerImpressionIds, robotArmAssignmentId, viaRobot }),
      NOON,
    )).order;
  const impression = (id: string) => db.selectFrom("crm_offer_impressions").select(["outcome", "source_order_id", "added_revenue"]).where("id", "=", id).executeTakeFirstOrThrow();
  const complete = async (orderId: string) => {
    await db.updateTable("orders").set({ status: "completed", payment_status: "paid" }).where("id", "=", orderId).execute();
    await db.transaction().execute((trx) => applyOrderToCrm(trx, orderId, NOON));
  };

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.query("UPDATE store_channels SET payment_timing = 'pay_at_counter'");
    for (let day = 1; day <= 7; day++) await client.query("INSERT INTO store_hours (store_id, day_of_week, open_time, close_time) VALUES ($1, $2, '07:00', '22:00')", [STORE, day]);
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    dishId = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Roti Bakar", base_price: 25_000, plu: "RB1" }).returning("id").executeTakeFirstOrThrow()).id;
    const cat = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Roti", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: cat.id, dish_id: dishId, sort_order: 0 }).execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("ties the accepted offer to the order, ignores one that was only shown, and credits the sale once the order completes", async () => {
    const taken = await accepted();
    const shownOnly = (await db.insertInto("crm_offer_impressions").values({ merchant_id: MERCHANT, reco_source: "popular", store_id: STORE, placement: "cart", dish_id: dishId }).returning("id").executeTakeFirstOrThrow()).id;
    const placed = await place([taken, shownOnly]);
    expect(await impression(taken)).toMatchObject({ outcome: "accepted", source_order_id: placed.id });
    expect((await impression(shownOnly)).source_order_id).toBeNull();
    await complete(placed.id);
    expect(await impression(taken)).toMatchObject({ outcome: "purchased", added_revenue: "25000" });
  });

  it("credits one sale to one offer when two accepted offers for the same dish came with the order", async () => {
    const first = await accepted();
    const second = await accepted();
    const placed = await place([first, second]);
    await complete(placed.id);
    const outcomes = [(await impression(first)).outcome, (await impression(second)).outcome].sort();
    expect(outcomes).toEqual(["accepted", "purchased"]);
  });

  it("frees an offer whose order expired, so the next order can carry it, and keeps one that belongs to a live order", async () => {
    const id = await accepted();
    const lost = await place([id]);
    // While the first order is alive, a second order does not take the offer over.
    const rival = await place([id]);
    expect((await impression(id)).source_order_id).toBe(lost.id);
    await db.updateTable("orders").set({ status: "expired" }).where("id", "=", lost.id).execute();
    const next = await place([id]);
    expect((await impression(id)).source_order_id).toBe(next.id);
    await complete(rival.id);
    expect((await impression(id)).outcome).toBe("accepted");
    await complete(next.id);
    expect((await impression(id)).outcome).toBe("purchased");
  });

  it("stamps the order with the arm of the guest's assignment (ROB-06a), control included, and nothing for another merchant's assignment", async () => {
    const other = (await db.insertInto("merchants").values({ name: "Lain", slug: "arm-other" }).returning("id").executeTakeFirstOrThrow()).id;
    const assign = (merchant: string, arm: "control" | "core" | "full") =>
      db.insertInto("robot_arm_assignment").values({ merchant_id: merchant, channel: "web", subject_hash: randomUUID().replaceAll("-", "").repeat(2), arm }).returning("id").executeTakeFirstOrThrow().then((r) => r.id);
    const armOf = (orderId: string) => db.selectFrom("orders").select("robot_arm").where("id", "=", orderId).executeTakeFirstOrThrow().then((r) => r.robot_arm);
    expect(await armOf((await place([], await assign(MERCHANT, "control"))).id)).toBe("control");
    expect(await armOf((await place([], await assign(MERCHANT, "core"))).id)).toBe("core");
    expect(await armOf((await place([], await assign(other, "full"))).id)).toBeNull();
    expect(await armOf((await place([])).id)).toBeNull();
  });

  it("labels only orders made through the chat, and a control-arm order without the chat stays unlabelled (ROB-10)", async () => {
    const viaOf = (orderId: string) => db.selectFrom("orders").select("via_robot").where("id", "=", orderId).executeTakeFirstOrThrow().then((r) => r.via_robot);
    expect(await viaOf((await place([], undefined, true)).id)).toBe(true);
    expect(await viaOf((await place([])).id)).toBe(false);
    const control = await db.insertInto("robot_arm_assignment").values({ merchant_id: MERCHANT, channel: "web", subject_hash: randomUUID().replaceAll("-", "").repeat(2), arm: "control" }).returning("id").executeTakeFirstOrThrow();
    expect(await viaOf((await place([], control.id)).id)).toBe(false);
  });
});
