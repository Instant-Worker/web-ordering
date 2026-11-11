import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { eraseCustomer, identifyCustomer } from "@/server/crm/customers";
import { maskPhone, normalizePhone } from "@/server/crm/contact";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/* #748: after "Hapus pelanggan" the number on orders and table bills keeps only its last four digits; other numbers and merchants are untouched. */
const NOW = new Date("2026-11-11T05:00:00Z");

describe.skipIf(!testDatabaseUrl)("hapus pelanggan menyamarkan nomor di pesanan (#748)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  let n = 0;

  const order = (m: Menu, phone: string) =>
    db
      .insertInto("orders")
      .values({
        merchant_id: m.merchantId,
        store_id: m.storeIds[0],
        channel: "takeaway",
        order_no: `M-${++n}`,
        business_date: "2026-11-11",
        rounding_mode: "none",
        status: "placed",
        payment_status: "paid",
        customer_phone: phone,
        customer_phone_origin: "guest_proven",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  const phoneOf = async (id: string) => (await db.selectFrom("orders").select("customer_phone").where("id", "=", id).executeTakeFirstOrThrow()).customer_phone;

  beforeAll(async () => {
    db = await freshDatabase();
    menu = await seedMerchant(db, "nostro");
    other = await seedMerchant(db, "kedai-lain");
    crm = crmDb(db);
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("menyisakan 4 digit terakhir di pesanan dan bill meja, dan tidak menyentuh nomor atau merchant lain", async () => {
    const phone = normalizePhone("081290020001")!;
    const keep = normalizePhone("081290020002")!;
    const made = await identifyCustomer(crm, menu.merchantId, { phone }, NOW);
    const mine = await order(menu, phone);
    const others = await order(menu, keep);
    const theirs = await order(other, phone);
    const table = await db.insertInto("dining_tables").values({ store_id: menu.storeIds[0], code: "91", area: "Uji", qr_token: randomUUID() }).returning("id").executeTakeFirstOrThrow();
    const bill = await db
      .insertInto("table_sessions")
      .values({ store_id: menu.storeIds[0], table_id: table.id, customer_phone: phone, customer_phone_origin: "cashier" })
      .returning("id")
      .executeTakeFirstOrThrow();

    await eraseCustomer(crm, menu.merchantId, made!.customerId, null, NOW);

    expect(await phoneOf(mine.id)).toBe(`****${phone.slice(-4)}`);
    expect(await phoneOf(others.id)).toBe(keep);
    expect(await phoneOf(theirs.id)).toBe(phone);
    expect((await db.selectFrom("table_sessions").select("customer_phone").where("id", "=", bill.id).executeTakeFirstOrThrow()).customer_phone).toBe(`****${phone.slice(-4)}`);
    expect(maskPhone(`****${phone.slice(-4)}`)).toBe(`****${phone.slice(-4)}`);
    // Not a valid number any more, so a bill struk cannot be sent to it.
    expect(await phoneOf(mine.id)).not.toMatch(/^\+[1-9][0-9]{7,14}$/);
  });
});
