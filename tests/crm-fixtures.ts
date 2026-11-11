import path from "node:path";
import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { OrderSnapshot, OrderSnapshotItem } from "@/server/crm/contracts";
import { toInt, type CrmDb } from "@/server/crm/db";

export const testDatabaseUrl = process.env.TEST_DATABASE_URL;

export async function freshDatabase(): Promise<Kysely<DB>> {
  const client = new Client({ connectionString: testDatabaseUrl });
  await client.connect();
  await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(client, path.join(process.cwd(), "db/migrations"));
  await client.end();
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 5 }) }) });
}

export interface Menu {
  merchantId: string;
  storeIds: string[];
  dishes: Record<string, { id: string; price: number; categoryId: string }>;
  /** Size options of Kopi Susu: regular and large. */
  sizeOptions: { regular: string; large: string };
}

/** A café menu close to what Nostro sells: coffee, tea, pastry, rice bowls, snacks. */
export async function seedMerchant(db: Kysely<DB>, slug: string): Promise<Menu> {
  const merchantId = (await db.insertInto("merchants").values({ name: slug, slug }).returning("id").executeTakeFirstOrThrow()).id;
  const storeIds = (
    await db
      .insertInto("stores")
      .values([
        { merchant_id: merchantId, code: "TEBET", name: "Tebet" },
        { merchant_id: merchantId, code: "BLOKM", name: "Blok M" },
      ])
      .returning("id")
      .execute()
  ).map((r) => r.id);
  const categories = Object.fromEntries(
    (
      await db
        .insertInto("categories")
        .values(["Kopi", "Non-kopi", "Pastry", "Makanan"].map((name, i) => ({ merchant_id: merchantId, name, sort_order: i })))
        .returning(["id", "name"])
        .execute()
    ).map((r) => [r.name, r.id]),
  );
  const list: [string, number, string][] = [
    ["Kopi Susu", 28000, "Kopi"],
    ["Americano", 25000, "Kopi"],
    ["Cappuccino", 32000, "Kopi"],
    ["Matcha Latte", 35000, "Non-kopi"],
    ["Es Teh Lemon", 20000, "Non-kopi"],
    ["Croissant", 27000, "Pastry"],
    ["Pain au Chocolat", 30000, "Pastry"],
    ["Banana Bread", 25000, "Pastry"],
    ["Nasi Ayam Sambal Matah", 48000, "Makanan"],
    ["Rice Bowl Beef Teriyaki", 55000, "Makanan"],
    ["Kentang Goreng", 25000, "Makanan"],
  ];
  const dishes: Menu["dishes"] = {};
  for (const [name, price, category] of list) {
    const id = (await db.insertInto("dishes").values({ merchant_id: merchantId, name, base_price: price }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("category_dishes").values({ category_id: categories[category], dish_id: id }).execute();
    dishes[name] = { id, price, categoryId: categories[category] };
  }
  const [regular, large] = await db
    .insertInto("dishes")
    .values([
      { merchant_id: merchantId, name: "Regular", base_price: 0, kind: "modifier" },
      { merchant_id: merchantId, name: "Large", base_price: 0, kind: "modifier" },
    ])
    .returning("id")
    .execute();
  const group = await db
    .insertInto("customization_groups")
    .values({ merchant_id: merchantId, parent_dish_id: dishes["Kopi Susu"].id, name: "Ukuran", min_select: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  const options = await db
    .insertInto("customization_options")
    .values([
      { merchant_id: merchantId, group_id: group.id, child_dish_id: regular.id, price_delta: 0, is_default: true },
      { merchant_id: merchantId, group_id: group.id, child_dish_id: large.id, price_delta: 6000, sort_order: 1 },
    ])
    .returning("id")
    .execute();
  return { merchantId, storeIds, dishes, sizeOptions: { regular: options[0].id, large: options[1].id } };
}

export interface LineSpec {
  dish: string;
  qty?: number;
  large?: boolean;
}

/** Order lines as the ordering side stores them: a top-level dish plus its customization lines. */
function snapshotItems(menu: Menu, lines: LineSpec[]): OrderSnapshotItem[] {
  const items: OrderSnapshotItem[] = [];
  for (const line of lines) {
    const dish = menu.dishes[line.dish];
    const qty = line.qty ?? 1;
    const id = randomUUID();
    items.push({ id, parentId: null, dishId: dish.id, customizationOptionId: null, depth: 0, name: line.dish, qty, unitPrice: dish.price, lineTotal: dish.price * qty });
    if (line.dish === "Kopi Susu") {
      const large = line.large ?? false;
      items.push({
        id: randomUUID(),
        parentId: id,
        dishId: dish.id,
        customizationOptionId: large ? menu.sizeOptions.large : menu.sizeOptions.regular,
        depth: 1,
        name: large ? "Large" : "Regular",
        qty,
        unitPrice: large ? 6000 : 0,
        lineTotal: large ? 6000 * qty : 0,
      });
    }
  }
  return items;
}

export function orderSnapshot(
  menu: Menu,
  input: {
    orderId?: string;
    phone?: string | null;
    email?: string | null;
    name?: string | null;
    lines: LineSpec[];
    status?: string;
    paymentStatus?: string;
    source?: OrderSnapshot["source"];
    /** How the guest was identified; "phone_otp" marks the number verified (#610). Default: typed. */
    identifiedBy?: OrderSnapshot["identifiedBy"];
    storeIndex?: number;
    refunded?: number;
    discount?: number;
    at: Date;
  },
): OrderSnapshot {
  const items = snapshotItems(menu, input.lines);
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const discount = input.discount ?? 0;
  const status = input.status ?? "completed";
  return {
    merchantId: menu.merchantId,
    orderId: input.orderId ?? randomUUID(),
    storeId: menu.storeIds[input.storeIndex ?? 0],
    orderNo: `T-${Math.floor(Math.random() * 1e6)}`,
    source: input.source ?? "qr_table",
    channel: "dine_in",
    deviceId: null,
    status,
    paymentStatus: input.paymentStatus ?? "paid",
    contact: input.phone || input.email ? { phone: input.phone ?? null, email: input.email ?? null, name: input.name ?? null } : null,
    identifiedBy: input.identifiedBy ?? (input.phone ? "phone_typed" : input.email ? "email_typed" : "none"),
    subtotal,
    discountTotal: discount,
    grandTotal: subtotal - discount,
    refundedAmount: input.refunded ?? 0,
    orderedAt: input.at,
    completedAt: status === "completed" ? new Date(input.at.getTime() + 20 * 60_000) : null,
    items,
  };
}

/**
 * The ledger rules every customer must satisfy, whatever happened to their orders:
 * - the balance on the profile is the sum of open lots and the sum of posted and held transactions,
 * - no lot has more left than it earned or less than zero (enforced by CHECK, re-checked here),
 * - each lot's remaining points are what it earned minus what posted and held debits took,
 * - total spent is the sum of the counted spend of the customer's orders,
 * - order count is the number of those orders that count.
 * Returns the customers that break a rule, with the reason.
 */
export async function ledgerViolations(db: CrmDb, merchantId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("crm_customers as c")
    .select([
      "c.id",
      "c.points_balance",
      "c.total_spent",
      "c.order_count",
      (eb) =>
        eb
          .selectFrom("crm_point_lots as l")
          .select((e) => e.fn.coalesce(e.fn.sum<string>("l.points_remaining"), e.val("0")).as("s"))
          .whereRef("l.customer_id", "=", "c.id")
          .as("lots"),
      (eb) =>
        eb
          .selectFrom("crm_point_transactions as t")
          .select((e) => e.fn.coalesce(e.fn.sum<string>("t.points"), e.val("0")).as("s"))
          .whereRef("t.customer_id", "=", "c.id")
          .where("t.status", "<>", "released")
          .as("ledger"),
      (eb) =>
        eb
          .selectFrom("crm_orders as o")
          .select((e) => e.fn.coalesce(e.fn.sum<string>("o.counted_spend"), e.val("0")).as("s"))
          .whereRef("o.customer_id", "=", "c.id")
          .as("spend"),
      (eb) =>
        eb
          .selectFrom("crm_orders as o")
          .select(sql<string>`count(DISTINCT coalesce(o.bill_ref, o.id))`.as("n"))
          .whereRef("o.customer_id", "=", "c.id")
          .where("o.counted_spend", ">", "0")
          .as("orders"),
    ])
    .where("c.merchant_id", "=", merchantId)
    .where("c.status", "=", "active")
    .execute();
  const problems: string[] = [];
  for (const row of rows) {
    if (toInt(row.points_balance) !== toInt(row.lots)) problems.push(`${row.id}: balance ${row.points_balance} != lots ${row.lots}`);
    if (toInt(row.points_balance) !== toInt(row.ledger)) problems.push(`${row.id}: balance ${row.points_balance} != ledger ${row.ledger}`);
    if (toInt(row.total_spent) !== toInt(row.spend)) problems.push(`${row.id}: total_spent ${row.total_spent} != orders ${row.spend}`);
    if (row.order_count !== toInt(row.orders)) problems.push(`${row.id}: order_count ${row.order_count} != ${row.orders}`);
  }
  const lots = await db
    .selectFrom("crm_point_lots as l")
    .leftJoin("crm_point_lot_usages as u", "u.lot_id", "l.id")
    .select(["l.id", "l.points_earned", "l.points_remaining", (eb) => eb.fn.coalesce(eb.fn.sum<string>("u.points"), eb.val("0")).as("used")])
    .where("l.merchant_id", "=", merchantId)
    .groupBy(["l.id", "l.points_earned", "l.points_remaining"])
    .execute();
  for (const lot of lots) {
    if (lot.points_earned - toInt(lot.used) !== lot.points_remaining) {
      problems.push(`lot ${lot.id}: earned ${lot.points_earned} - used ${lot.used} != remaining ${lot.points_remaining}`);
    }
  }
  return problems;
}

/** A reward check that says the item is on sale everywhere, for tests that are not about T-31. */
export const ALWAYS_ON_SALE = async () => true;

/**
 * A WhatsApp promo to a guest, for BERHENTI tests (ADR-091, D14): `status` 'sent' with `sentAt` over a
 * channel (`channelId`; NULL is the shared number before the column), or 'queued'. Raw rows, because the
 * point is the state the stop rule reads, not the way a promo is made.
 */
export async function seedPromo(
  db: Kysely<DB>,
  o: { merchantId: string; customerId: string; phone: string; status?: "sent" | "queued"; sentAt?: Date; channelId?: string | null },
): Promise<string> {
  const template = await db
    .insertInto("crm_message_templates")
    .values({ merchant_id: o.merchantId, name: `Promo ${randomUUID().slice(0, 8)}`, channel: "whatsapp", purpose: "marketing", body: "Halo {{nama}}", approval_status: "approved" })
    .returning("id")
    .executeTakeFirstOrThrow();
  const status = o.status ?? "sent";
  const row = await db
    .insertInto("crm_messages")
    .values({
      merchant_id: o.merchantId,
      customer_id: o.customerId,
      template_id: template.id,
      channel: "whatsapp",
      purpose: "marketing",
      to_address: o.phone,
      body: "Halo",
      dedupe_key: randomUUID(),
      status,
      send_after: o.sentAt ?? new Date("2026-10-21T04:00:00Z"),
      sent_at: status === "sent" ? (o.sentAt ?? new Date("2026-10-21T04:00:00Z")) : null,
      channel_id: o.channelId ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/** Every guest phone on file has written to our number first, so a WhatsApp promo may reach it (ADR-071). */
export async function allWroteFirst(db: Kysely<DB> | import("@/server/crm/db").CrmDb, at: Date): Promise<void> {
  await (db as Kysely<DB>)
    .insertInto("crm_whatsapp_contacts")
    .columns(["phone", "last_inbound_at"])
    .expression((eb) => eb.selectFrom("crm_identities").select(["value", sql<Date>`${at.toISOString()}::timestamptz`.as("t")]).where("kind", "=", "phone").where("value", "like", "+%").distinct())
    .onConflict((oc) => oc.column("phone").doUpdateSet({ last_inbound_at: at }))
    .execute();
}
