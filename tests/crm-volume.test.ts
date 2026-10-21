import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { OrderSnapshot } from "@/server/crm/contracts";
import { crmDb, toInt, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, markVerified } from "@/server/crm/customers";
import { applyOrderSnapshot, countedSpend } from "@/server/crm/orders";
import { holdPointsForOrder } from "@/server/crm/points";
import { listTiers, tierForSpend } from "@/server/crm/program";
import { countSegment, SEGMENT_PRESETS } from "@/server/crm/segments";
import { runCrmMaintenance } from "@/server/crm/maintenance";
import { FakeMessageSender } from "@/server/crm/messaging";
import { crmOverview } from "@/server/crm/reports";
import { getRecommendations, topPairs } from "@/server/crm/recommendations";
import { buildOrderSnapshot, relayOrderEvents } from "@/server/crm-bridge";
import { ALWAYS_ON_SALE, freshDatabase, ledgerViolations, orderSnapshot, seedMerchant, testDatabaseUrl, type LineSpec, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const day = 86_400_000;
const START = new Date("2026-03-01T01:00:00Z");
const NOW = new Date(START.getTime() + 180 * day);

/** Small seeded generator so every run builds the same café history. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.skipIf(!testDatabaseUrl)("CRM with a realistic order history", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe("orders flowing from the ordering tables", () => {
    let methodId: string;

    beforeAll(async () => {
      methodId = (
        await db.insertInto("merchant_payment_methods").values({ merchant_id: menu.merchantId, payment_method_code: "qris" }).returning("id").executeTakeFirstOrThrow()
      ).id;
    });

    async function placeOrder(phone: string | null, lines: LineSpec[], extra: { customerId?: string; status?: string; payment?: string; email?: string } = {}) {
      const items = lines.map((l) => ({ ...l, price: menu.dishes[l.dish].price * (l.qty ?? 1) }));
      const total = items.reduce((s, i) => s + i.price, 0);
      const order = await db
        .insertInto("orders")
        .values({
          merchant_id: menu.merchantId,
          store_id: menu.storeIds[0],
          customer_id: extra.customerId ?? null,
          source: "qr_table",
          channel: "dine_in",
          rounding_mode: "none",
          business_date: "2026-09-26",
          order_no: `Q-${Math.random().toString(36).slice(2, 8)}`,
          customer_phone: phone,
          customer_email: extra.email ?? null,
          customer_name: phone ? "Tamu" : null,
          subtotal: total,
          grand_total: total,
          status: extra.status ?? "placed",
          payment_status: extra.payment ?? "paid",
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      for (const [i, line] of items.entries()) {
        const top = await db
          .insertInto("order_items")
          .values({ order_id: order.id, dish_id: menu.dishes[line.dish].id, name_snapshot: line.dish, unit_price: menu.dishes[line.dish].price, qty: line.qty ?? 1, line_total: line.price, sort_order: i })
          .returning("id")
          .executeTakeFirstOrThrow();
        if (line.dish === "Kopi Susu") {
          await db
            .insertInto("order_items")
            .values({ order_id: order.id, parent_order_item_id: top.id, depth: 1, dish_id: menu.dishes[line.dish].id, customization_option_id: menu.sizeOptions.regular, name_snapshot: "Regular", unit_price: 0, qty: line.qty ?? 1, line_total: 0 })
            .execute();
        }
      }
      return { id: order.id, total };
    }

    const outboxQueued = async () =>
      toInt((await db.selectFrom("event_outbox").select((eb) => eb.fn.countAll<string>().as("n")).where("status", "in", ["queued", "failed"]).executeTakeFirstOrThrow()).n);

    it("turns every order change into one CRM update, and writes the profile id back on the guest", async () => {
      const guest = await db.insertInto("customers").values({ merchant_id: menu.merchantId, phone: "+6281277700001", name: "Tamu Setia" }).returning("id").executeTakeFirstOrThrow();
      const order = await placeOrder("0812 7770 0001", [{ dish: "Kopi Susu", qty: 2 }, { dish: "Croissant" }], { customerId: guest.id });
      await db.updateTable("orders").set({ status: "preparing" }).where("id", "=", order.id).execute();
      await db.updateTable("orders").set({ status: "completed", completed_at: new Date() }).where("id", "=", order.id).execute();
      expect(await outboxQueued()).toBe(3);
      const relayed = await relayOrderEvents(db);
      expect(relayed).toEqual({ applied: 1, failed: 0 });
      expect(await outboxQueued()).toBe(0);

      const crmOrder = await crm.selectFrom("crm_orders").selectAll().where("source_order_id", "=", order.id).executeTakeFirstOrThrow();
      expect(crmOrder).toMatchObject({ status: "completed", counted_spend: String(order.total), points_earned: 8, identified_by: "phone_typed" });
      const guestRow = await db.selectFrom("customers").select("crm_customer_id").where("id", "=", guest.id).executeTakeFirstOrThrow();
      expect(guestRow.crm_customer_id).toBe(crmOrder.customer_id);
      const items = await crm.selectFrom("crm_order_items").select(["name", "depth"]).where("crm_order_id", "=", crmOrder.id).orderBy("depth").orderBy("name").execute();
      expect(items).toEqual([
        { name: "Croissant", depth: 0 },
        { name: "Kopi Susu", depth: 0 },
        { name: "Regular", depth: 1 },
      ]);

      // Re-delivering everything changes nothing.
      await db.updateTable("event_outbox").set({ status: "queued" }).execute();
      await relayOrderEvents(db);
      const again = await crm.selectFrom("crm_point_transactions").select("points").where("crm_order_id", "=", crmOrder.id).execute();
      expect(again).toEqual([{ points: 8 }]);
    });

    it("keeps relaying when two guests turn out to be the same member", async () => {
      // Ordering keeps a phone-only guest and an email-only guest; one order carrying both makes
      // them one CRM member, and only one guest row can hold the link.
      const byPhone = await db.insertInto("customers").values({ merchant_id: menu.merchantId, phone: "+6281277700055", name: "Tamu HP" }).returning("id").executeTakeFirstOrThrow();
      const byEmail = await db.insertInto("customers").values({ merchant_id: menu.merchantId, email: "tamu55@example.com", name: "Tamu Email" }).returning("id").executeTakeFirstOrThrow();
      const first = await placeOrder("0812 7770 0055", [{ dish: "Croissant" }], { customerId: byPhone.id, status: "completed" });
      const second = await placeOrder("0812 7770 0055", [{ dish: "Croissant" }], { customerId: byEmail.id, status: "completed", email: "tamu55@example.com" });
      expect(await relayOrderEvents(db)).toEqual({ applied: 2, failed: 0 });
      const orders = await crm.selectFrom("crm_orders").select("customer_id").where("source_order_id", "in", [first.id, second.id]).execute();
      expect(new Set(orders.map((o) => o.customer_id)).size).toBe(1);
      const links = await db.selectFrom("customers").select(["id", "crm_customer_id"]).where("id", "in", [byPhone.id, byEmail.id]).execute();
      expect(links.find((l) => l.id === byPhone.id)?.crm_customer_id).toBe(orders[0].customer_id);
      expect(links.find((l) => l.id === byEmail.id)?.crm_customer_id).toBeNull();
    });

    it("reverses points when a refund succeeds, not when it is only requested", async () => {
      const order = await placeOrder("081277700002", [{ dish: "Rice Bowl Beef Teriyaki", qty: 2 }], { status: "completed" });
      await relayOrderEvents(db);
      const payment = await db
        .insertInto("payments")
        .values({ order_id: order.id, merchant_payment_method_id: methodId, amount: order.total, status: "paid", idempotency_key: `pay-${order.id}` })
        .returning("id")
        .executeTakeFirstOrThrow();
      const refund = await db.insertInto("refunds").values({ order_id: order.id, payment_id: payment.id, amount: 55000, reason: "Satu porsi salah" }).returning("id").executeTakeFirstOrThrow();
      await relayOrderEvents(db);
      const points = async () =>
        toInt((await crm.selectFrom("crm_orders").select("points_earned").where("source_order_id", "=", order.id).executeTakeFirstOrThrow()).points_earned);
      expect(await points()).toBe(11);
      await db.updateTable("refunds").set({ status: "succeeded" }).where("id", "=", refund.id).execute();
      await db.updateTable("orders").set({ payment_status: "partially_refunded" }).where("id", "=", order.id).execute();
      await relayOrderEvents(db);
      expect(await points()).toBe(5);
      const snapshot = await buildOrderSnapshot(db, order.id);
      expect(snapshot?.refundedAmount).toBe(55000);
    });

    it("keeps an order without contact details for sales numbers but gives it no customer", async () => {
      const order = await placeOrder(null, [{ dish: "Americano" }], { status: "completed" });
      await relayOrderEvents(db);
      const row = await crm.selectFrom("crm_orders").select(["customer_id", "identified_by"]).where("source_order_id", "=", order.id).executeTakeFirstOrThrow();
      expect(row).toEqual({ customer_id: null, identified_by: "none" });
    });

    it("marks a bad event failed, keeps going, and gives up after ten tries", async () => {
      await db.insertInto("event_outbox").values({ merchant_id: menu.merchantId, payload: JSON.stringify({ type: "order.changed", order_id: "not-a-uuid" }) }).execute();
      const good = await placeOrder("081277700003", [{ dish: "Matcha Latte" }], { status: "completed" });
      const first = await relayOrderEvents(db);
      expect(first).toEqual({ applied: 1, failed: 1 });
      expect(await crm.selectFrom("crm_orders").select("id").where("source_order_id", "=", good.id).executeTakeFirst()).toBeTruthy();
      for (let i = 0; i < 12; i++) await relayOrderEvents(db);
      const bad = await db.selectFrom("event_outbox").select(["status", "attempts", "last_error"]).where(sql<boolean>`payload->>'order_id' = 'not-a-uuid'`).executeTakeFirstOrThrow();
      expect(bad).toMatchObject({ status: "failed", attempts: 10 });
      expect(bad.last_error).toMatch(/uuid/);
    });
  });

  describe("six months of a busy café", () => {
    const random = rng(20260926);
    const pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)];
    const finals = new Map<string, OrderSnapshot>();
    const phoneOfOrder = new Map<string, string>();
    const phones: string[] = [];
    let applied = 0;

    const baskets: LineSpec[][] = [
      [{ dish: "Kopi Susu" }, { dish: "Croissant" }],
      [{ dish: "Kopi Susu", large: true }],
      [{ dish: "Americano" }, { dish: "Banana Bread" }],
      [{ dish: "Cappuccino" }, { dish: "Pain au Chocolat" }],
      [{ dish: "Rice Bowl Beef Teriyaki" }, { dish: "Es Teh Lemon" }],
      [{ dish: "Nasi Ayam Sambal Matah" }, { dish: "Es Teh Lemon" }, { dish: "Kentang Goreng" }],
      [{ dish: "Matcha Latte" }],
      [{ dish: "Kopi Susu", qty: 3 }, { dish: "Croissant", qty: 2 }, { dish: "Kentang Goreng" }],
    ];

    beforeAll(async () => {
      // 350 regulars with a long-tail visit rate, plus walk-ins without contact details.
      for (let i = 0; i < 350; i++) phones.push(`0819${String(10000000 + i * 7919).slice(-8)}`);
      const weight = phones.map((_, i) => 1 / (1 + i / 12));
      const totalWeight = weight.reduce((a, b) => a + b, 0);
      const pickPhone = () => {
        let r = random() * totalWeight;
        for (let i = 0; i < phones.length; i++) if ((r -= weight[i]) <= 0) return phones[i];
        return phones.at(-1)!;
      };
      const verified = new Set<string>();

      for (let n = 0; n < 2600; n++) {
        const orderedAt = new Date(START.getTime() + random() * 179 * day);
        const walkIn = random() < 0.15;
        const phone = walkIn ? null : pickPhone();
        const basket = pick(baskets);
        const source = pick(["qr_table", "qr_table", "qr_table", "web", "kiosk", "console"] as const);
        let snap = orderSnapshot(menu, { phone, name: phone ? `Pelanggan ${phone.slice(-4)}` : null, lines: basket, source, storeIndex: random() < 0.6 ? 0 : 1, status: "placed", at: orderedAt });
        const t = orderedAt;

        // Some members pay part of the order with points.
        if (phone && random() < 0.06) {
          const id = (await identifyCustomer(crm, menu.merchantId, { phone }, t))!.customerId;
          if (!verified.has(phone)) {
            await markVerified(crm, menu.merchantId, id, "phone", t, ALWAYS_ON_SALE);
            verified.add(phone);
          }
          const balance = toInt((await crm.selectFrom("crm_customers").select("points_balance").where("id", "=", id).executeTakeFirstOrThrow()).points_balance);
          const points = Math.min(balance, Math.floor((snap.subtotal * 0.5) / 100));
          if (points >= 100) {
            const hold = await holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId: id, orderId: snap.orderId, points, orderSubtotal: snap.subtotal, now: t });
            snap = { ...snap, discountTotal: hold.discount, grandTotal: snap.subtotal - hold.discount };
          }
        }

        const states: OrderSnapshot[] = [snap, { ...snap, status: "completed", completedAt: new Date(t.getTime() + 25 * 60_000) }];
        const r = random();
        const last = states[1];
        if (r < 0.05) states.push({ ...last, status: "cancelled", completedAt: null });
        else if (r < 0.08) states.push({ ...last, paymentStatus: "partially_refunded", refundedAmount: Math.floor(last.grandTotal / 2) });
        else if (r < 0.1) states.push({ ...last, status: "refunded", paymentStatus: "refunded", refundedAmount: last.grandTotal });
        // Delivery is at-least-once and unordered: replay some states and deliver some late.
        const deliveries = [...states];
        if (random() < 0.1) deliveries.push(states[states.length - 1]);
        if (random() < 0.05 && states.length === 2) deliveries.splice(0, 2, states[1], states[0], states[1]);
        for (const state of deliveries) {
          await applyOrderSnapshot(crm, state, new Date(t.getTime() + 30 * 60_000), { rewardOnSale: ALWAYS_ON_SALE });
          applied++;
        }
        finals.set(snap.orderId, states[states.length - 1]);
        if (phone) phoneOfOrder.set(snap.orderId, phone);
      }
      // About 5,700 snapshots applied one at a time: about 80 s on a quiet CI runner, but over 240 s on a
      // runner busy enough to make every phase of the run three to four times slower (#396, run 39258914460).
      // The budget catches a seed that hangs, not one that waits for a shared host.
    }, 600_000);

    it("keeps every ledger consistent", async () => {
      expect(applied).toBeGreaterThan(5000);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("has the spend and order count of every customer right", async () => {
      const expected = new Map<string, { spend: number; orders: number }>();
      for (const [orderId, snap] of finals) {
        const phone = phoneOfOrder.get(orderId);
        if (!phone) continue;
        const e = expected.get(phone) ?? { spend: 0, orders: 0 };
        const counted = countedSpend(snap);
        e.spend += counted;
        if (counted > 0) e.orders++;
        expected.set(phone, e);
      }
      const rows = await crm
        .selectFrom("crm_customers as c")
        .innerJoin("crm_identities as i", "i.customer_id", "c.id")
        .select(["i.value", "c.total_spent", "c.order_count"])
        .where("c.merchant_id", "=", menu.merchantId)
        .where("i.value", "like", "+62819%")
        .execute();
      expect(rows.length).toBe(expected.size);
      for (const row of rows) {
        const e = expected.get(`0${row.value.slice(3)}`)!;
        expect({ phone: row.value, spend: toInt(row.total_spent), orders: row.order_count }).toEqual({ phone: row.value, spend: e.spend, orders: e.orders });
      }
    });

    it("runs the scheduled jobs and leaves every customer in the tier their spend earns", async () => {
      const report = await runCrmMaintenance(crm, new FakeMessageSender(), NOW);
      expect(report.nightlyMerchants).toBe(1);
      const again = await runCrmMaintenance(crm, new FakeMessageSender(), new Date(NOW.getTime() + 60_000));
      expect(again.nightlyMerchants).toBe(0);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
      const tiers = await listTiers(crm, menu.merchantId);
      const customers = await crm.selectFrom("crm_customers").select(["tier_id", "total_spent"]).where("merchant_id", "=", menu.merchantId).where("status", "=", "active").execute();
      for (const c of customers) expect(c.tier_id).toBe(tierForSpend(tiers, toInt(c.total_spent))?.id);
      expect(new Set(customers.map((c) => c.tier_id)).size).toBe(3);
    });

    it("counts every segment preset the same way a plain filter over the profiles does", async () => {
      const rows = await crm.selectFrom("crm_customers").selectAll().where("merchant_id", "=", menu.merchantId).where("status", "=", "active").execute();
      const kiosk = new Set(
        (await crm.selectFrom("crm_orders").select("customer_id").where("merchant_id", "=", menu.merchantId).where("source", "=", "kiosk").where("counted_spend", ">", "0").execute()).map((r) => r.customer_id),
      );
      const ago = (d: number) => new Date(NOW.getTime() - d * day);
      const expected: Record<string, number> = {
        new: rows.filter((c) => c.created_at >= ago(30) && c.order_count <= 1).length,
        loyal: rows.filter((c) => c.order_count >= 5 && c.last_order_at && c.last_order_at >= ago(30)).length,
        at_risk: rows.filter((c) => c.order_count >= 2 && c.last_order_at && c.last_order_at < ago(30) && c.last_order_at >= ago(90)).length,
        lost: rows.filter((c) => c.order_count >= 1 && c.last_order_at && c.last_order_at < ago(90)).length,
        big_spender: rows.filter((c) => toInt(c.total_spent) >= 1_000_000).length,
        kiosk: rows.filter((c) => kiosk.has(c.id)).length,
      };
      for (const preset of SEGMENT_PRESETS) {
        expect({ preset: preset.key, count: await countSegment(crm, menu.merchantId, preset.rules, NOW) }).toEqual({ preset: preset.key, count: expected[preset.key] });
      }
      expect(expected.loyal).toBeGreaterThan(5);
      expect(expected.lost + expected.at_risk).toBeGreaterThan(5);
    });

    it("finds the pairs the café actually sells together", async () => {
      const pairs = await topPairs(crm, menu.merchantId);
      const named = pairs.map((p) => [p.dishName, p.relatedName].sort().join(" + "));
      expect(named).toContain("Es Teh Lemon + Rice Bowl Beef Teriyaki");
      expect(named).toContain("Croissant + Kopi Susu");
      const catalog = Object.entries(menu.dishes).map(([name, d]) => ({ id: d.id, name, price: d.price, categoryIds: [d.categoryId], imageUrl: null, available: true }));
      const recos = await getRecommendations(crm, {
        merchantId: menu.merchantId,
        storeId: menu.storeIds[0],
        source: "qr_table",
        placement: "cart",
        catalog,
        cart: [{ dishId: menu.dishes.Cappuccino.id, qty: 1, lineTotal: 32000, optionIds: [] }],
        now: NOW,
      });
      expect(recos[0]).toMatchObject({ recoSource: "pairing", name: "Pain au Chocolat" });
    });

    it("reports the same revenue the orders add up to", async () => {
      const overview = await crmOverview(crm, menu.merchantId, START, NOW);
      let memberRevenue = 0;
      let allRevenue = 0;
      for (const [orderId, snap] of finals) {
        const counted = countedSpend(snap);
        allRevenue += counted;
        if (phoneOfOrder.has(orderId)) memberRevenue += counted;
      }
      expect(overview.memberRevenue).toBe(memberRevenue);
      expect(overview.memberRevenueShare).toBeCloseTo(memberRevenue / allRevenue, 5);
      expect(overview.identification.find((s) => s.source === "kiosk")?.orders).toBeGreaterThan(0);
      expect(overview.points.outstanding).toBeGreaterThan(0);
      expect(overview.repeatRate).toBeGreaterThan(0.5);
    });
  });
});
