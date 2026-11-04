import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { waRupiah } = await import("@/server/order/wa/money");
const { applyWaLines, cancelUnpaidWaOrder, confirmWaDraft, expireWaDrafts, startWaDraft, WA_DRAFT_TTL_MS } = await import("@/server/order/wa/draft");
const { quoteGuestOrder } = await import("@/server/order/place");
const { settle } = await import("@/server/counter/payments");
const { PROVEN_ORIGINS } = await import("@/server/counter/member-events");
type CounterContext = import("@/server/counter/context").CounterContext;
type GuestItemInput = import("@/server/order/place").GuestItemInput;

/*
 * Order by WhatsApp, part a (ADR-090, #764): the draft and the order the server makes from it, against
 * PostgreSQL on a Nostro-shaped menu. No WhatsApp traffic, no AI and no payment link exist yet.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const PEER = "+6281234567801";
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;

const listFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });

describe("Rupiah text for WhatsApp", () => {
  it("writes integer rupiah with dot thousands and refuses a fraction", () => {
    expect([0, 999, 1_000, 88_000, 1_234_567].map(waRupiah)).toEqual(["Rp0", "Rp999", "Rp1.000", "Rp88.000", "Rp1.234.567"]);
    expect(() => waRupiah(1000.5)).toThrow();
  });
});

describe("what the WhatsApp order code may touch (ADR-090, K1, K7)", () => {
  const wa = listFiles("src/server/order/wa").map((file) => ({ file, text: readFileSync(file, "utf8") }));

  it("never imports a payment provider, the POS or Counter's payment code, and never queues a POS job", () => {
    expect(wa.length).toBeGreaterThan(0);
    for (const { file, text } of wa) {
      expect(text, file).not.toMatch(/midtrans|@\/server\/pos|server\/payments|counter\/payments|enqueueOrderPush|snap/i);
    }
  });

  it("never marks an order paid: the only payment_status it writes is the unpaid of a cancel", () => {
    for (const { file, text } of wa) {
      const writes = [...text.matchAll(/payment_status:\s*"([a-z_]+)"/g)].map((m) => m[1]);
      expect(writes.filter((value) => value !== "unpaid"), file).toEqual([]);
    }
  });

  it("uses no floating point for money", () => {
    for (const { file, text } of wa) expect(text, file).not.toMatch(/parseFloat|toFixed|Math\.(round|floor|ceil)\(/);
  });

  it("is placed paid at the counter only: the placement path has no payment link yet", () => {
    const place = readFileSync("src/server/order/place.ts", "utf8");
    expect(place).toContain('const gatewayOn = !counterOnly && channel.paymentTiming === "pay_per_order"');
  });

  it("keeps wa_inbound out of the proven origins", () => {
    expect(PROVEN_ORIGINS.has("wa_inbound")).toBe(false);
    expect(readFileSync("src/server/crm-bridge/index.ts", "utf8")).toMatch(/guest_proven.*counter_proven/);
  });
});

describe("every reader of an order's source knows 'whatsapp' (Research, ADR-090)", () => {
  // An order from WhatsApp does not play win campaigns: its number is not proven.
  const NOT_FOR_WHATSAPP = new Set(["src/server/crm/win-campaigns.ts"]);
  it("lists whatsapp wherever a list of the guest sources names qr_table", () => {
    const missing: string[] = [];
    for (const file of listFiles("src")) {
      if (file.endsWith("server/db/types.ts") || NOT_FOR_WHATSAPP.has(file)) continue;
      const text = readFileSync(file, "utf8");
      for (const list of text.matchAll(/\[[^\]\n]*"qr_table"[^\]\n]*\]/g)) if (!list[0].includes('"whatsapp"')) missing.push(`${file}: ${list[0]}`);
    }
    expect(missing).toEqual([]);
  });

  it("keeps win campaigns off WhatsApp on purpose", () => {
    expect(readFileSync("src/server/crm/win-campaigns.ts", "utf8")).toContain('SELF_ORDER_SOURCES: readonly OrderSource[] = ["web", "qr_table"]');
  });
});

describe.skipIf(!testDatabaseUrl)("Order by WhatsApp: draft and order against PostgreSQL", () => {
  let db: Kysely<DB>;
  const dish: Record<string, string> = {};
  const option: Record<string, string> = {};

  const setChannel = (values: { payment_timing?: string; is_enabled?: boolean }) =>
    db.updateTable("store_channels").set(values).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();
  const kopi = (qty = 1, extra: Partial<GuestItemInput> = {}): GuestItemInput => ({ dishId: dish["Kopi"], qty, note: null, options: [{ optionId: option["Less sugar"], qty: 1, options: [] }], ...extra });
  const plain = (name: string, qty = 1): GuestItemInput => ({ dishId: dish[name], qty, note: null, options: [] });
  const draftFor = (peer = PEER, name: string | null = "Sari", now = NOON) => startWaDraft(db, { merchantId: MERCHANT, storeId: STORE, peer, orderChannel: "takeaway", customerName: name }, now);
  /** A draft with lines, awaiting confirmation. */
  const ready = async (lines: GuestItemInput[], peer = PEER, now = NOON) => {
    const result = await applyWaLines(db, await draftFor(peer, "Sari", now), lines, now);
    if (!result.ok) throw new Error(`refused: ${result.code}`);
    return result;
  };
  const confirm = (draft: { id: string; version: number }, now = NOON) => confirmWaDraft(db, { merchantId: MERCHANT, draftId: draft.id, version: draft.version }, now);
  const orderRow = (id: string) => db.selectFrom("orders").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const waOrders = (peer = PEER) => db.selectFrom("orders").select("id").where("source", "=", "whatsapp").where("customer_phone", "=", peer).where("status", "<>", "cancelled").execute();
  const posJobs = (id: string) => db.selectFrom("integration_jobs").select("id").where("entity_type", "=", "order").where("entity_id", "=", id).execute();
  const till = (): CounterContext =>
    ({ db, device: { id: null, storeId: STORE, merchantId: MERCHANT }, actor: { membershipId: null, permissions: new Set() }, now: NOON, at: NOON, offline: false }) as unknown as CounterContext;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Uji WA", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    const add = async (name: string, price: number, kind: "item" | "modifier" = "item") => {
      dish[name] = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: price, kind }).returning("id").executeTakeFirstOrThrow()).id;
      if (kind === "item") await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dish[name], sort_order: 0 }).execute();
    };
    await add("Kopi", 20_000);
    await add("Es Teh", 10_000);
    await add("Roti", 15_000);
    await add("Less sugar", 0, "modifier");
    await add("Normal sugar", 0, "modifier");
    await add("Oat milk", 8_000, "modifier");
    const group = async (parent: string, name: string, min: number, max: number) =>
      (await db.insertInto("customization_groups").values({ merchant_id: MERCHANT, parent_dish_id: dish[parent], name, min_select: min, max_select: max, sort_order: 0 }).returning("id").executeTakeFirstOrThrow()).id;
    const addOption = async (groupId: string, name: string) => {
      option[name] = (await db.insertInto("customization_options").values({ merchant_id: MERCHANT, group_id: groupId, child_dish_id: dish[name], price_delta: name === "Oat milk" ? 8_000 : 0, max_qty: 1 }).returning("id").executeTakeFirstOrThrow()).id;
    };
    const sugar = await group("Kopi", "Gula", 1, 1);
    await addOption(sugar, "Less sugar");
    await addOption(sugar, "Normal sugar");
    await addOption(await group("Kopi", "Susu", 0, 1), "Oat milk");
    // Roti is counted: two are left.
    await db.updateTable("dishes").set({ track_stock: true }).where("id", "=", dish["Roti"]).execute();
    await db.insertInto("stock_movements").values({ store_id: STORE, dish_id: dish["Roti"], type: "stock_in", qty: "2" }).execute();
    await db.insertInto("charge_rules").values({ merchant_id: MERCHANT, type: "tax", code: "pb1", name: "PB1 10%", sequence: 1, base: "running_total", rate: "10.000" }).execute();
    await db.insertInto("store_hours").values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" }))).execute();
    // A POS, so a paid order gets a job.
    const integration = await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: integration.id, entity_type: "store", entity_id: STORE, external_code: "UJI-TEBET" },
        ...["Kopi", "Es Teh", "Roti"].map((name, i) => ({ integration_id: integration.id, entity_type: "dish", entity_id: dish[name], external_code: `WA-${i}` })),
      ])
      .execute();
  });

  beforeEach(async () => {
    await setChannel({ payment_timing: "pay_at_counter", is_enabled: true });
    await db.updateTable("store_dish_prices").set({ is_available: true }).where("store_id", "=", STORE).execute();
    await db.updateTable("wa_order_drafts").set({ status: "cancelled" }).where("status", "in", ["collecting", "awaiting_confirm"]).execute();
    // Orders an earlier case left unpaid would be replaced by the next draft of the same number.
    await db.updateTable("orders").set({ status: "cancelled" }).where("source", "=", "whatsapp").where("status", "=", "placed").execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe("the draft", () => {
    it("is one open draft per number and branch, also when three messages start it at once", async () => {
      const drafts = await Promise.all([draftFor(), draftFor(), draftFor()]);
      expect(new Set(drafts.map((d) => d.id)).size).toBe(1);
      const open = await db.selectFrom("wa_order_drafts").select("id").where("peer", "=", PEER).where("status", "in", ["collecting", "awaiting_confirm"]).execute();
      expect(open).toHaveLength(1);
    });

    it("keeps no price: the lines hold ids, quantities and notes, and the total is the server's quote", async () => {
      const { draft, quote } = await ready([kopi(2, { options: [{ optionId: option["Less sugar"], qty: 1, options: [] }, { optionId: option["Oat milk"], qty: 1, options: [] }] }), plain("Es Teh")]);
      const stored = await db.selectFrom("wa_order_drafts").select(["lines", "shown_total", "status"]).where("id", "=", draft.id).executeTakeFirstOrThrow();
      expect(JSON.stringify(stored.lines)).not.toMatch(/price|total|harga/i);
      // Kopi 20.000 + oat 8.000 = 28.000, twice, + Es Teh 10.000 = 66.000; PB1 10% = 6.600.
      expect(quote).toMatchObject({ subtotal: 66_000, grandTotal: 72_600 });
      expect(quote.lines.map((line) => [line.name, line.qty, line.lineTotal])).toEqual([["Kopi", 2, 56_000], ["Es Teh", 1, 10_000]]);
      expect(stored).toMatchObject({ status: "awaiting_confirm", shown_total: "72600" });
      expect(Number(stored.shown_total)).toBe((await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: [kopi(2, { options: [{ optionId: option["Less sugar"], qty: 1, options: [] }, { optionId: option["Oat milk"], qty: 1, options: [] }] }), plain("Es Teh")], storeId: STORE }, NOON)).grandTotal);
    });

    it("refuses what the web cart refuses, with the server's reason, and leaves the draft as it was", async () => {
      const draft = await draftFor();
      const refused = async (lines: GuestItemInput[]) => {
        const result = await applyWaLines(db, draft, lines, NOON);
        expect(result.ok).toBe(false);
        return result as { ok: false; code: string; message: string };
      };
      // A required choice left empty.
      expect((await refused([kopi(1, { options: [] })])).code).toBe("invalid_choice");
      // Two sugars where one is the most.
      expect((await refused([kopi(1, { options: [{ optionId: option["Less sugar"], qty: 1, options: [] }, { optionId: option["Normal sugar"], qty: 1, options: [] }] })])).code).toBe("invalid_choice");
      // A choice that belongs to another dish.
      expect((await refused([{ ...plain("Es Teh"), options: [{ optionId: option["Oat milk"], qty: 1, options: [] }] }])).code).toBe("invalid_choice");
      // More Roti than the two in stock.
      expect((await refused([plain("Roti", 3)])).code).toBe("unavailable");
      // A dish this branch has switched off.
      await db.insertInto("store_dish_prices").values({ store_id: STORE, dish_id: dish["Es Teh"], channel: "takeaway", is_available: false }).onConflict((oc) => oc.columns(["store_id", "dish_id", "channel"]).doUpdateSet({ is_available: false })).execute();
      expect((await refused([plain("Es Teh")])).code).not.toBe("");
      // A dish that is not on the menu at all, and a quantity above the cart limit.
      expect((await refused([{ dishId: randomUUID(), qty: 1, note: null, options: [] }])).ok).toBe(false);
      expect((await refused([plain("Kopi", 51)])).ok).toBe(false);
      const after = await db.selectFrom("wa_order_drafts").select(["status", "version"]).where("id", "=", draft.id).executeTakeFirstOrThrow();
      expect(after).toEqual({ status: "collecting", version: 1 });
    });
  });

  describe("BENAR places the order the guest read", () => {
    it("saves it as a WhatsApp order at the counter: unproven number, unpaid, the kitchen, stock and POS wait", async () => {
      const { draft, quote } = await ready([kopi(2), plain("Roti")]);
      const result = await confirm(draft);
      if (!result.ok) throw new Error(result.code);
      const row = await orderRow(result.order.id);
      expect(row).toMatchObject({
        source: "whatsapp",
        customer_phone: PEER,
        customer_phone_origin: "wa_inbound",
        status: "placed",
        payment_status: "pay_at_counter",
        kitchen_awaits_payment: true,
        is_test: false,
      });
      // Every figure the guest read is the order's own (acceptance criterion 3).
      expect(Number(row.grand_total)).toBe(quote.grandTotal);
      expect(result.order.grandTotal).toBe(quote.grandTotal);
      expect(await posJobs(row.id)).toEqual([]);
      expect(await db.selectFrom("payments").select("id").where("order_id", "=", row.id).execute()).toEqual([]);
      expect(await db.selectFrom("order_items").select("id").where("order_id", "=", row.id).where("kitchen_sent_at", "is not", null).execute()).toEqual([]);
      expect(await db.selectFrom("wa_order_drafts").select(["status", "order_id"]).where("id", "=", draft.id).executeTakeFirstOrThrow()).toEqual({ status: "placed", order_id: row.id });
    });

    it("goes to the POS once Counter has it paid in full, and only then (K7)", async () => {
      const { draft } = await ready([plain("Es Teh", 2)]);
      const result = await confirm(draft);
      if (!result.ok) throw new Error(result.code);
      const id = result.order.id;
      expect(await posJobs(id)).toEqual([]);
      await settle(till(), { kind: "order", id });
      expect(await posJobs(id)).toHaveLength(1);
      expect((await orderRow(id)).payment_status).toBe("paid");
    });

    it("is one order when BENAR arrives twice, also five times at once", async () => {
      const { draft } = await ready([plain("Es Teh")]);
      const results = await Promise.all([1, 2, 3, 4, 5].map(() => confirm(draft)));
      const ids = new Set(results.map((r) => (r.ok ? r.order.id : r.code)));
      expect(ids.size).toBe(1);
      expect(results.filter((r) => r.ok && r.created)).toHaveLength(1);
      expect(await waOrders()).toHaveLength(1);
      const again = await confirm(draft);
      expect(again).toMatchObject({ ok: true, created: false });
    });

    it("counts only for the version the guest read: an older BENAR places nothing", async () => {
      const first = await ready([plain("Es Teh")]);
      const second = await applyWaLines(db, first.draft, [plain("Es Teh", 2)], NOON);
      if (!second.ok) throw new Error(second.code);
      expect(second.draft.version).toBe(first.draft.version + 1);
      expect(await confirm(first.draft)).toMatchObject({ ok: false, code: "stale" });
      expect(await waOrders()).toEqual([]);
      expect(await confirm(second.draft)).toMatchObject({ ok: true });
    });

    it("places nothing when the price moved after the summary, asks again, and the old BENAR no longer counts", async () => {
      const { draft } = await ready([plain("Es Teh")]);
      await db.updateTable("dishes").set({ base_price: 12_000 }).where("id", "=", dish["Es Teh"]).execute();
      try {
        const result = await confirm(draft);
        expect(result).toMatchObject({ ok: false, code: "price_changed", previousTotal: 11_000 });
        if (result.ok || !("quote" in result)) throw new Error("expected price_changed");
        expect(result.quote.grandTotal).toBe(13_200);
        expect(await waOrders()).toEqual([]);
        expect(await confirm(draft)).toMatchObject({ ok: false, code: "stale" });
        expect(await confirm(result.draft)).toMatchObject({ ok: true });
        expect(Number((await orderRow((await waOrders())[0].id)).grand_total)).toBe(13_200);
      } finally {
        await db.updateTable("dishes").set({ base_price: 10_000 }).where("id", "=", dish["Es Teh"]).execute();
      }
    });

    it("places nothing when an item sold out, the branch closed or the channel went off since the summary", async () => {
      const { draft } = await ready([plain("Roti", 2)]);
      await db.insertInto("stock_movements").values({ store_id: STORE, dish_id: dish["Roti"], type: "adjustment", qty: "-2" }).execute();
      expect(await confirm(draft)).toMatchObject({ ok: false, code: "unavailable" });
      await db.insertInto("stock_movements").values({ store_id: STORE, dish_id: dish["Roti"], type: "stock_in", qty: "2" }).execute();

      const ok = await ready([plain("Es Teh")], "+6281234567802");
      expect(await confirm(ok.draft, new Date("2026-09-26T03:00:00+07:00"))).toMatchObject({ ok: false, code: "closed" });

      const off = await ready([plain("Es Teh")], "+6281234567803");
      await setChannel({ is_enabled: false });
      expect(await confirm(off.draft)).toMatchObject({ ok: false, code: "channel_unavailable" });
      expect(await db.selectFrom("orders").select("id").where("source", "=", "whatsapp").where("customer_phone", "in", [PEER, "+6281234567802", "+6281234567803"]).where("status", "<>", "cancelled").execute()).toEqual([]);
    });

    it("is paid at the counter even where the channel is paid online first and no gateway is set up", async () => {
      await setChannel({ payment_timing: "pay_per_order" });
      const { draft } = await ready([plain("Es Teh")]);
      const result = await confirm(draft);
      if (!result.ok) throw new Error(result.code);
      expect(await orderRow(result.order.id)).toMatchObject({ payment_status: "pay_at_counter", status: "placed" });
    });

    it("never turns a draft of another merchant into an order", async () => {
      const { draft } = await ready([plain("Es Teh")]);
      expect(await confirmWaDraft(db, { merchantId: randomUUID(), draftId: draft.id, version: draft.version }, NOON)).toMatchObject({ ok: false, code: "not_found" });
    });

    it("expires after 30 minutes without a message: BENAR then places nothing, and a new draft starts clean", async () => {
      const { draft } = await ready([plain("Es Teh")]);
      const late = new Date(NOON.getTime() + WA_DRAFT_TTL_MS + 1_000);
      expect(await confirm(draft, late)).toMatchObject({ ok: false, code: "expired" });
      expect(await waOrders()).toEqual([]);
      const fresh = await draftFor(PEER, "Sari", late);
      expect(fresh.id).not.toBe(draft.id);
      expect(fresh.lines).toEqual([]);
      await ready([plain("Es Teh")], "+6281234567804");
      expect(await expireWaDrafts(db, late)).toBeGreaterThanOrEqual(1);
    });

    it("is a test order for a number on the merchant's CRM test list: not a real order, no POS job (R-WA-10)", async () => {
      const phone = "+6287832132821";
      // The owner's test list is the daily summary's active recipients (ADR-079).
      await db.insertInto("owner_summary_recipients").values({ merchant_id: MERCHANT, name: "Nomor uji", phone, status: "active" }).execute();
      const { draft } = await ready([plain("Es Teh")], phone);
      const result = await confirm(draft);
      if (!result.ok) throw new Error(result.code);
      const row = await orderRow(result.order.id);
      expect(row).toMatchObject({ is_test: true, source: "whatsapp" });
      expect(await posJobs(row.id)).toEqual([]);
    });
  });

  describe("one open order per number, and nobody pays twice (K3)", () => {
    it("replaces the guest's unpaid order with the new one", async () => {
      const first = await confirm((await ready([plain("Es Teh")])).draft);
      if (!first.ok) throw new Error(first.code);
      const next = await ready([plain("Es Teh", 2)]);
      expect(next.draft.replacesOrderId).toBe(first.order.id);
      const second = await confirm(next.draft);
      if (!second.ok) throw new Error(second.code);
      expect(second.replacedOrderId).toBe(first.order.id);
      expect(await orderRow(first.order.id)).toMatchObject({ status: "cancelled", payment_status: "unpaid" });
      expect((await orderRow(second.order.id)).status).toBe("placed");
      expect(await db.selectFrom("order_status_history").select("to_status").where("order_id", "=", first.order.id).where("to_status", "=", "cancelled").execute()).toHaveLength(1);
    });

    it("leaves a paid order alone: the replacement waits for another BENAR and the old order stays paid", async () => {
      const first = await confirm((await ready([plain("Es Teh")])).draft);
      if (!first.ok) throw new Error(first.code);
      const next = await ready([plain("Es Teh", 2)]);
      await settle(till(), { kind: "order", id: first.order.id });
      const refused = await confirm(next.draft);
      expect(refused).toMatchObject({ ok: false, code: "previous_paid" });
      if (refused.ok || !("draft" in refused)) throw new Error("expected previous_paid");
      expect(refused.draft.replacesOrderId).toBeNull();
      expect(await waOrders()).toHaveLength(1);
      // Confirming again makes the new order and cancels nothing that was paid.
      const placed = await confirm(refused.draft);
      expect(placed).toMatchObject({ ok: true, replacedOrderId: null });
      expect((await orderRow(first.order.id)).payment_status).toBe("paid");
    });

    it("cancels only an order Counter has recorded nothing against, and never one from the web", async () => {
      const placed = await confirm((await ready([plain("Es Teh")])).draft);
      if (!placed.ok) throw new Error(placed.code);
      const cash = (await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirstOrThrow()).id;
      await db.insertInto("payments").values({ order_id: placed.order.id, merchant_payment_method_id: cash, amount: 1_000, status: "paid", idempotency_key: randomUUID() }).execute();
      expect(await cancelUnpaidWaOrder(db, MERCHANT, placed.order.id, NOON)).toBe(false);
      expect((await orderRow(placed.order.id)).status).toBe("placed");

      const clean = await confirm((await ready([plain("Es Teh")], "+6281234567805")).draft);
      if (!clean.ok) throw new Error(clean.code);
      expect(await cancelUnpaidWaOrder(db, MERCHANT, clean.order.id, NOON)).toBe(true);
      expect(await cancelUnpaidWaOrder(db, MERCHANT, clean.order.id, NOON)).toBe(false);

      const web = await db.selectFrom("orders").select("id").where("source", "=", "web").executeTakeFirst();
      if (web) expect(await cancelUnpaidWaOrder(db, MERCHANT, web.id, NOON)).toBe(false);
    });
  });
});
