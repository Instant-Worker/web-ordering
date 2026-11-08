import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { crmDb } from "@/server/crm/db";
import { ALWAYS_ON_SALE, orderSnapshot } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { applyOrderSnapshot } = await import("@/server/crm/orders");
const { handleOpenWaInbound } = await import("@/server/whatsapp/inbound/router");
const { exactInterpreter } = await import("./exact-interpreter");
const { runWaOrderQueue } = await import("@/server/order/wa/queue");
const { saveBundle } = await import("@/server/robot/bundles");
const { saveOfferRules, saveWaEnabled } = await import("@/server/robot/settings");
const { subjectHash } = await import("@/server/robot/offer-service");
const { armFor } = await import("@/server/robot/arms");

/*
 * Kak Servi's offers and name in the WhatsApp order chat (ROB-05g, ADR-107), against PostgreSQL on a small menu. OpenWA is a stand-in
 * transport and the reader is the exact one; nothing is sent to a real number and no model is called.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const SECRET = "whk-0123456789abcdef0123456789";
const SHARED = "servana";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: SHARED, OPENWA_WEBHOOK_SECRET: SECRET, ORDER_BASE_URL: "https://servana.test" };
const OFFER_ES_TEH = "Sekalian Es Teh (Rp10.000), Kak? Balas *YA* kalau mau, atau *TIDAK*.";

class Capture implements MessageSender {
  readonly channels = ["whatsapp"] as const;
  sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `wa-${this.sent.length}` };
  }
}

describe.skipIf(!testDatabaseUrl)("Kak Servi in the WhatsApp order chat against PostgreSQL", () => {
  let db: Kysely<DB>;
  let seq = 0;
  let clock = NOON.getTime();
  const capture = new Capture();
  const dish: Record<string, string> = {};
  const peer = () => `+62813880${String(++seq).padStart(5, "0")}`;

  /** One guest message in through the webhook, read and answered; returns what the guest was sent. */
  const talk = async (number: string, text: string): Promise<string[]> => {
    const at = new Date((clock += 30_000));
    const id = randomUUID();
    const chat = `${number.slice(1)}@c.us`;
    const body = { event: "message.received", timestamp: at.toISOString(), sessionId: SHARED, idempotencyKey: id, deliveryId: randomUUID(), data: { id, chatId: chat, from: chat, to: "6281100000000@c.us", body: text, type: "chat", fromMe: false, timestamp: Math.floor(at.getTime() / 1000) } };
    const raw = JSON.stringify(body);
    const signature = `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
    const before = capture.sent.length;
    await handleOpenWaInbound(db, { signature, body, raw }, ENV, at, { sender: capture, senderNames: async () => ({ fallback: "Nostro Cafe", byStore: {} }) });
    const queue = { env: ENV, interpreter: exactInterpreter, sender: capture };
    await runWaOrderQueue(db, queue, at);
    await runWaOrderQueue(db, queue, new Date(at.getTime() + 6_000));
    return capture.sent.slice(before).filter((m) => m.to === number).map((m) => m.body);
  };
  /** A guest at the summary of the order text, named. Returns the summary message. */
  const toSummary = async (number: string, order: string) => {
    await talk(number, "PESAN NOSTRO-TBT");
    await talk(number, `ambil sendiri. ${order}`);
    return (await talk(number, "Rani"))[0]!;
  };
  /** Kak Servi on in WhatsApp at a level, with these ways, and the arms of the split (default: no split). */
  const robot = async (o: { wa?: boolean; level?: "off" | "soft" | "active"; ways?: string[]; arms?: [number, number, number] } = {}) => {
    await saveOfferRules(db, MERCHANT, o.level ?? "soft", [], o.ways);
    await saveWaEnabled(db, MERCHANT, o.wa ?? true);
    const [control, core, full] = o.arms ?? [0, 0, 100];
    await db.updateTable("robot_settings").set({ arm_control_pct: control, arm_core_pct: core, arm_full_pct: full }).where("merchant_id", "=", MERCHANT).execute();
  };
  const log = (number: string) => {
    const subject = subjectHash("wa", MERCHANT, number)!;
    return db.selectFrom("robot_offer_log").selectAll().where("merchant_id", "=", MERCHANT).where("subject_hash", "=", subject).orderBy("created_at").orderBy("id").execute();
  };
  const events = async (number: string) => (await log(number)).map((row) => `${row.way}:${row.event}`);
  const draftOf = (number: string) => db.selectFrom("wa_order_drafts").selectAll().where("peer", "=", number).where("status", "in", ["collecting", "awaiting_choice", "awaiting_confirm"]).executeTakeFirst();
  const orderOf = async (number: string) => (await db.selectFrom("orders").selectAll().where("source", "=", "whatsapp").where("customer_phone", "=", number).where("status", "!=", "cancelled").execute())[0];
  const pending = async (number: string) => (await db.selectFrom("wa_order_conversations").select("pending_offer").where("peer", "=", number).executeTakeFirstOrThrow()).pending_offer;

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

    const category = async (name: string) => (await db.insertInto("categories").values({ merchant_id: MERCHANT, name, sort_order: 0 }).returning("id").executeTakeFirstOrThrow()).id;
    const food = await category("Makanan");
    const drinks = await category("Minuman");
    const packages = await category("Paket");
    const add = async (name: string, price: number, categoryId: string | null, order = 0) => {
      dish[name] = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: price, kind: categoryId ? "item" : "modifier" }).returning("id").executeTakeFirstOrThrow()).id;
      if (categoryId) await db.insertInto("category_dishes").values({ category_id: categoryId, dish_id: dish[name], sort_order: order }).execute();
    };
    await add("Roti Bakar", 15_000, food);
    await add("Nasi Goreng", 25_000, food, 1);
    // First in the drinks, and it asks for a size: the web chat opens a sheet for it, WhatsApp leaves it to the menu.
    await add("Kopi Tubruk", 18_000, drinks, 0);
    await add("Es Teh", 10_000, drinks, 1);
    await add("Teh Tarik", 12_000, drinks, 2);
    await add("Paket Roti Teh", 20_000, packages);
    await add("Reguler", 0, null);
    await add("Besar", 0, null);
    const size = (await db.insertInto("customization_groups").values({ merchant_id: MERCHANT, parent_dish_id: dish["Kopi Tubruk"], name: "Ukuran", min_select: 1, max_select: 1, sort_order: 0 }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("customization_options").values({ merchant_id: MERCHANT, group_id: size, child_dish_id: dish["Reguler"], price_delta: 0, max_qty: 1, sort_order: 0 }).execute();
    await db.insertInto("customization_options").values({ merchant_id: MERCHANT, group_id: size, child_dish_id: dish["Besar"], price_delta: 5_000, max_qty: 1, sort_order: 1 }).execute();
    await db.insertInto("pairing_rules").values({ merchant_id: MERCHANT, when_category_id: food, suggest_category_ids: [drinks] }).execute();
    await saveBundle(db, MERCHANT, dish["Paket Roti Teh"], [dish["Roti Bakar"], dish["Es Teh"]]);
    await db.insertInto("store_hours").values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" }))).execute();
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter" }).where("store_id", "=", STORE).execute();
    await db.insertInto("wa_order_settings").values({ merchant_id: MERCHANT, enabled: true, tone: "santai", code_prefix: "NOSTRO" }).execute();
  });

  beforeEach(async () => {
    capture.sent = [];
    await robot({ wa: false, level: "off" });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe("off until the merchant turns it on", () => {
    it("keeps today's greeting and adds no offer to the summary while the switch is off, whatever the level", async () => {
      await robot({ wa: false, level: "active" });
      const number = peer();
      expect(await talk(number, "PESAN NOSTRO-TBT")).toEqual(["Halo Kak! Mau pesan dari Nostro Cafe Tebet ya. Diambil sendiri atau makan di tempat?"]);
      await talk(number, "ambil sendiri. 1x Roti Bakar");
      const [summary] = await talk(number, "Rani");
      expect(summary).toBe("Siap, Kak. Ini pesanannya:\n1x Roti Bakar Rp15.000\nTotal *Rp15.000*, ambil sendiri, atas nama Kak Rani.\nBetul? Balas *BENAR*, atau tulis yang mau diubah.");
      expect(await log(number)).toEqual([]);
      expect(await pending(number)).toBeNull();
    });

    it("names the assistant from Studio's Karakter in the greeting once it is on, and makes no offer at level off", async () => {
      await robot({ wa: true, level: "off" });
      await db.updateTable("robot_settings").set({ display_name: "Kak Nostro" }).where("merchant_id", "=", MERCHANT).execute();
      const number = peer();
      expect(await talk(number, "PESAN NOSTRO-TBT")).toEqual(["Halo Kak! Aku Kak Nostro, asisten AI Nostro Cafe Tebet. Mau pesan ya? Diambil sendiri atau makan di tempat?"]);
      await talk(number, "ambil sendiri. 1x Roti Bakar");
      const [summary] = await talk(number, "Rani");
      expect(summary).not.toContain("YA");
      await db.updateTable("robot_settings").set({ display_name: "Kak Servi" }).where("merchant_id", "=", MERCHANT).execute();
    });
  });

  describe("an offer under the summary, answered with YA or TIDAK", () => {
    it("adds one offer to the summary's own message, applies it on YA, and BENAR places the order with both lines", async () => {
      await robot();
      const number = peer();
      const summary = await toSummary(number, "1x Roti Bakar");
      expect(summary).toBe(`Siap, Kak. Ini pesanannya:\n1x Roti Bakar Rp15.000\nTotal *Rp15.000*, ambil sendiri, atas nama Kak Rani.\nBetul? Balas *BENAR*, atau tulis yang mau diubah.\n\n${OFFER_ES_TEH}`);
      expect(await pending(number)).toMatchObject({ dishId: dish["Es Teh"], version: (await draftOf(number))!.version });
      const [again] = await talk(number, "YA");
      expect(again).toBe("Siap, Kak. Ini pesanannya:\n1x Roti Bakar Rp15.000\n1x Es Teh Rp10.000\nTotal *Rp25.000*, ambil sendiri, atas nama Kak Rani.\nBetul? Balas *BENAR*, atau tulis yang mau diubah.");
      expect(await pending(number)).toBeNull();
      await talk(number, "BENAR");
      const order = await orderOf(number);
      expect(order).toMatchObject({ grand_total: "25000", payment_status: "pay_at_counter" });
      expect(await events(number)).toEqual(["complement:shown", "complement:accepted"]);
    });

    it("logs the offer under the WhatsApp channel with a keyed hash of the number, the price from the menu, and never the number or the guest's words", async () => {
      await robot();
      const number = peer();
      await toSummary(number, "1x Roti Bakar");
      await talk(number, "YA");
      const rows = await log(number);
      expect(rows.map((row) => [row.channel, row.store_id, row.dish_id, row.price_rupiah, row.event])).toEqual([
        ["wa", STORE, dish["Es Teh"], 10_000, "shown"],
        ["wa", STORE, dish["Es Teh"], 10_000, "accepted"],
      ]);
      expect(rows[0]!.subject_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(rows)).not.toContain(number.slice(3));
    });

    it("takes a plain iya kak for YA", async () => {
      await robot();
      const number = peer();
      await toSummary(number, "1x Roti Bakar");
      const [again] = await talk(number, "iya kak");
      expect(again).toContain("1x Es Teh Rp10.000");
    });

    it("on TIDAK leaves the summary as it was, logs the decline, and offers nothing more in the conversation", async () => {
      await robot();
      const number = peer();
      await toSummary(number, "1x Roti Bakar");
      expect(await talk(number, "TIDAK")).toEqual(["Siap, Kak. Pesanan di atas tetap sama. Kalau sudah betul, balas *BENAR*."]);
      expect(await pending(number)).toBeNull();
      expect((await draftOf(number))!.shown_total).toBe("15000");
      expect(await events(number)).toEqual(["complement:shown", "complement:declined"]);
      await talk(number, "GANTI");
      const [next] = await talk(number, "1x Nasi Goreng");
      expect(next).toContain("1x Nasi Goreng Rp25.000");
      expect(next).not.toContain("YA");
      await talk(number, "BENAR");
      expect(await orderOf(number)).toMatchObject({ grand_total: "25000" });
    });

    it("answers a YA to an offer from another draft version with the order-stays text, not 'belum paham', and changes nothing", async () => {
      await robot();
      const number = peer();
      await toSummary(number, "1x Roti Bakar");
      const offer = (await pending(number)) as { version: number };
      await db.updateTable("wa_order_conversations").set({ pending_offer: JSON.stringify({ ...offer, version: offer.version + 1 }) }).where("peer", "=", number).execute();
      expect(await talk(number, "YA")).toEqual(["Siap, Kak. Pesanan di atas tetap sama. Kalau sudah betul, balas *BENAR*."]);
      expect(await pending(number)).toBeNull();
      expect((await draftOf(number))!.shown_total).toBe("15000");
      expect(await events(number)).toEqual(["complement:shown"]);
    });

    it("lets BENAR confirm the summary above the offer unchanged, and the offer lapses", async () => {
      await robot();
      const number = peer();
      await toSummary(number, "1x Roti Bakar");
      const [done] = await talk(number, "BENAR");
      expect(done).toContain("Pesanan Kakak sudah diteruskan ke kasir");
      expect(await orderOf(number)).toMatchObject({ grand_total: "15000" });
      expect(await pending(number)).toBeNull();
      expect(await events(number)).toEqual(["complement:shown"]);
    });

    it("lets any other message lapse the offer: a later YA is the CRM's word and changes nothing", async () => {
      await robot();
      const number = peer();
      await toSummary(number, "1x Roti Bakar");
      await talk(number, "GANTI");
      expect(await pending(number)).toBeNull();
      await talk(number, "YA");
      const draft = await draftOf(number);
      expect(draft!.lines).toEqual([]);
      expect(await events(number)).toEqual(["complement:shown"]);
    });

    it("leaves a YA with no offer waiting to the CRM, as before", async () => {
      await robot();
      const number = peer();
      await talk(number, "YA");
      expect(await db.selectFrom("wa_order_conversations").select("id").where("peer", "=", number).execute()).toEqual([]);
      expect(await draftOf(number)).toBeUndefined();
    });

    it("offers once per turn and twice per conversation, never the same dish again", async () => {
      await robot();
      const number = peer();
      const first = await toSummary(number, "1x Roti Bakar");
      expect(first.match(/Balas \*YA\*/g)).toHaveLength(1);
      await talk(number, "GANTI");
      const [second] = await talk(number, "1x Nasi Goreng");
      expect(second).toContain("Sekalian Teh Tarik (Rp12.000), Kak?");
      await talk(number, "GANTI");
      const [third] = await talk(number, "1x Roti Bakar, 1x Nasi Goreng");
      expect(third).not.toContain("YA");
      expect(await events(number)).toEqual(["complement:shown", "complement:shown"]);
    });

    it("does not offer a dish that asks for a choice: the menu has the sheet for it", async () => {
      await robot();
      const number = peer();
      const summary = await toSummary(number, "1x Roti Bakar");
      expect(summary).not.toContain("Kopi Tubruk");
      expect(summary).toContain("Es Teh");
    });

    it("drops the offer waiting when the guest asks for STAF", async () => {
      await robot();
      const number = peer();
      await toSummary(number, "1x Roti Bakar");
      await talk(number, "STAF");
      expect(await pending(number)).toBeNull();
    });
  });

  describe("the ways that change a line", () => {
    it("offers a size step and applies it on YA with the price difference from the menu", async () => {
      await robot({ level: "active" });
      const number = peer();
      const summary = await toSummary(number, "1x Kopi Tubruk reguler");
      expect(summary).toContain("Naik ke Besar untuk Kopi Tubruk, Kak? Selisihnya Rp5.000 per item. Balas *YA* kalau mau, atau *TIDAK*.");
      const [again] = await talk(number, "YA");
      expect(again).toContain("1x Kopi Tubruk (Besar) Rp23.000");
      await talk(number, "BENAR");
      expect(await orderOf(number)).toMatchObject({ grand_total: "23000" });
      expect(await events(number)).toEqual(["upsize:shown", "upsize:accepted"]);
    });

    it("offers a package when the cart holds its parts, and swaps one portion of each for it on YA", async () => {
      await robot({ level: "active" });
      const number = peer();
      const summary = await toSummary(number, "1x Roti Bakar, 1x Es Teh");
      // The parts are listed in the package's own order, which is by id.
      expect(summary).toMatch(/Ganti (Es Teh dan Roti Bakar|Roti Bakar dan Es Teh) jadi Paket Roti Teh, Kak\? Hemat Rp5\.000\. Balas \*YA\* kalau mau, atau \*TIDAK\*\./);
      const [again] = await talk(number, "YA");
      expect(again).toContain("1x Paket Roti Teh Rp20.000");
      expect(again).not.toContain("Roti Bakar");
      await talk(number, "BENAR");
      expect(await orderOf(number)).toMatchObject({ grand_total: "20000" });
    });

    it("states the threshold nudge without asking for a reply, so a YA after it is not ours", async () => {
      await robot({ level: "active", ways: ["threshold"] });
      await db.updateTable("robot_settings").set({ threshold_rupiah: 20_000, threshold_reward: "gratis es teh" }).where("merchant_id", "=", MERCHANT).execute();
      const number = peer();
      const summary = await toSummary(number, "1x Roti Bakar");
      expect(summary).toContain("Tambah Rp5.000 lagi, dapat gratis es teh, Kak. Kalau tidak, lanjut saja.");
      expect(summary).not.toContain("*YA*");
      expect(await pending(number)).toBeNull();
      expect(await events(number)).toEqual(["threshold:shown"]);
      await db.updateTable("robot_settings").set({ threshold_rupiah: null, threshold_reward: null }).where("merchant_id", "=", MERCHANT).execute();
    });

    it("never asks how many people on WhatsApp", async () => {
      await robot({ level: "active", ways: ["headcount"] });
      const number = peer();
      const summary = await toSummary(number, "1x Roti Bakar");
      expect(summary).not.toMatch(/berapa orang/i);
      expect(await log(number)).toEqual([]);
    });

    it("answers in the merchant's tone", async () => {
      await robot();
      await db.updateTable("wa_order_settings").set({ tone: "formal" }).where("merchant_id", "=", MERCHANT).execute();
      const number = peer();
      const summary = await toSummary(number, "1x Roti Bakar");
      expect(summary).toContain("Apakah Anda ingin menambahkan Es Teh (Rp10.000)? Jika berkenan, balas *YA*. Jika tidak, balas *TIDAK*.");
      await db.updateTable("wa_order_settings").set({ tone: "santai" }).where("merchant_id", "=", MERCHANT).execute();
    });
  });

  describe("the random split for a WhatsApp number (ROB-05g, ROB-06a)", () => {
    it("draws the number once, shows control nothing, and stamps its order with the arm and the assignment", async () => {
      await robot({ arms: [100, 0, 0] });
      const number = peer();
      const summary = await toSummary(number, "1x Roti Bakar");
      expect(summary).not.toContain("YA");
      expect(await log(number)).toEqual([]);
      const subject = subjectHash("wa", MERCHANT, number)!;
      const assigned = await db.selectFrom("robot_arm_assignment").selectAll().where("merchant_id", "=", MERCHANT).where("channel", "=", "wa").where("subject_hash", "=", subject).execute();
      expect(assigned).toHaveLength(1);
      expect(assigned[0]).toMatchObject({ arm: "control" });
      // Changing the weights (the split stays in force) moves nobody.
      await robot({ arms: [0, 100, 0] });
      await talk(number, "BENAR");
      expect(await orderOf(number)).toMatchObject({ robot_arm: "control", robot_assignment_id: assigned[0]!.id });
      expect(await db.selectFrom("robot_arm_assignment").select("id").where("merchant_id", "=", MERCHANT).where("subject_hash", "=", subject).execute()).toHaveLength(1);
    });

    it("gives the core arm only the supplementary ways: a package is not offered to it, and it is stamped core", async () => {
      await robot({ level: "active", arms: [0, 100, 0] });
      const number = peer();
      const summary = await toSummary(number, "1x Roti Bakar, 1x Es Teh");
      expect(summary).not.toContain("Paket Roti Teh");
      await talk(number, "BENAR");
      expect(await orderOf(number)).toMatchObject({ robot_arm: "core" });
      // The same cart for a number drawn into the full arm gets the package.
      await robot({ level: "active", arms: [1, 0, 99] });
      let other = peer();
      while (armFor(subjectHash("wa", MERCHANT, other)!, { control: 1, core: 0, full: 99 }) !== "full") other = peer();
      expect(await toSummary(other, "1x Roti Bakar, 1x Es Teh")).toContain("Paket Roti Teh");
      await talk(other, "BENAR");
      expect((await orderOf(other))!.robot_arm).toBe("full");
    });

    it("assigns and stamps nothing while Kak Servi is off on WhatsApp or the level is off", async () => {
      for (const o of [{ wa: false, level: "active" as const }, { wa: true, level: "off" as const }]) {
        await robot({ ...o, arms: [50, 25, 25] });
        const number = peer();
        await toSummary(number, "1x Roti Bakar");
        await talk(number, "BENAR");
        expect((await orderOf(number))!.robot_arm).toBeNull();
        expect(await db.selectFrom("robot_arm_assignment").select("id").where("merchant_id", "=", MERCHANT).where("subject_hash", "=", subjectHash("wa", MERCHANT, number)!).execute()).toEqual([]);
      }
    });
  });

  describe("favourites only for a number a code proved (ROB-05f)", () => {
    /** A customer of this merchant whose two paid orders hold Nasi Goreng, with the number proven by a code or only typed. */
    const regular = async (number: string, proven: boolean) => {
      const menu = { merchantId: MERCHANT, storeIds: [STORE], dishes: { "Nasi Goreng": { id: dish["Nasi Goreng"]!, price: 25_000, categoryId: "" } }, sizeOptions: { regular: "", large: "" } } as Parameters<typeof orderSnapshot>[0];
      for (const daysAgo of [20, 9]) {
        const at = new Date(NOON.getTime() - daysAgo * 86_400_000);
        await applyOrderSnapshot(crmDb(db), orderSnapshot(menu, { phone: number, lines: [{ dish: "Nasi Goreng" }], at }), at, { rewardOnSale: ALWAYS_ON_SALE });
      }
      if (proven) await db.updateTable("crm_identities").set({ verified_at: NOON }).where("merchant_id", "=", MERCHANT).where("kind", "=", "phone").where("value", "=", number).execute();
    };

    it("puts the favourite under the summary of a proven number, and nothing under a number only typed", async () => {
      await robot({ level: "active", ways: ["favourite"] });
      const proven = peer();
      await regular(proven, true);
      expect(await toSummary(proven, "1x Roti Bakar")).toContain("Kakak sering pesan Nasi Goreng (Rp25.000). Tambah lagi, Kak? Balas *YA* kalau mau, atau *TIDAK*.");
      expect(await events(proven)).toEqual(["favourite:shown"]);
      const [again] = await talk(proven, "YA");
      expect(again).toContain("1x Nasi Goreng Rp25.000");
      const typed = peer();
      await regular(typed, false);
      expect(await toSummary(typed, "1x Roti Bakar")).not.toContain("sering pesan");
      expect(await log(typed)).toEqual([]);
    });
  });
});
