import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { adjustPoints } from "@/server/crm/points";
import { addTestCustomer } from "@/server/crm/test-customers";
import { ensureProgram } from "@/server/crm/program";
import type { MessageSender, OutgoingMessage } from "@/server/crm/sender";
import { issueVoucher, saveVoucherProgram, type VoucherProgramInput } from "@/server/crm/vouchers";
import { freshDatabase, seedMerchant, seedPromo, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { handleOpenWaInbound } = await import("@/server/whatsapp/inbound/router");
const { waQuestionsThisMonth, waRepliesOn, setWaRepliesOn } = await import("@/server/whatsapp/inbound/settings");
const { pruneInboundEvents } = await import("@/server/owner-summary/reply");

/*
 * The read keywords over WhatsApp (ADR-091, #745 part c): POIN, STEMPEL, VOUCHER, BANTUAN, a number from
 * the list, the unknown-word notice, the merchant's switch, the 300-a-day cap, the monthly count, and
 * BERHENTI's narrower set (D14). OpenWA is a stand-in transport; nothing is sent to a real number.
 */

const SECRET = "whk-0123456789abcdef0123456789";
const SHARED = "servana";
const OWN = "kopi-own";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: SHARED, OPENWA_WEBHOOK_SECRET: SECRET };
const T0 = new Date("2026-11-03T05:00:00Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const hours = (n: number) => minutes(n * 60);
const DAY = 86_400_000;

class Capture implements MessageSender {
  readonly channels = ["whatsapp"] as const;
  sent: OutgoingMessage[] = [];
  fail = false;
  async send(message: OutgoingMessage) {
    if (this.fail) throw new Error("OpenWA could not be reached");
    this.sent.push(message);
    return { providerMessageId: `wa-${this.sent.length}` };
  }
  get bodies() {
    return this.sent.map((m) => m.body);
  }
}

const voucherBase: VoucherProgramInput = {
  name: "Potongan 10rb",
  discountType: "amount",
  value: 10_000,
  maxDiscount: null,
  minSpend: 0,
  freeDishId: null,
  storeIds: null,
  channels: null,
  sharedCode: null,
  validDays: 30,
  startsAt: null,
  endsAt: null,
  usageLimit: null,
  perCustomerLimit: 1,
  pointsCost: null,
  minTierRank: 0,
  isActive: true,
};

describe.skipIf(!testDatabaseUrl)("guest keywords over WhatsApp", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let kopi: Menu;
  let teh: Menu;
  let ownChannelId: string;
  let sharedChannelId: string;
  let seq = 0;
  const phone = () => `+62813660${String(++seq).padStart(5, "0")}`;
  const names = async (merchantId: string) => ({ fallback: merchantId === kopi.merchantId ? "Kopi Tiga" : "Teh Dua", byStore: {} });

  const delivery = (number: string, text: string, o: { id?: string; session?: string; at?: Date; data?: Record<string, unknown> } = {}) => {
    const id = o.id ?? randomUUID();
    const when = o.at ?? T0;
    const chat = `${number.slice(1)}@c.us`;
    return {
      event: "message.received",
      timestamp: when.toISOString(),
      sessionId: o.session ?? SHARED,
      idempotencyKey: id,
      deliveryId: randomUUID(),
      data: { id, chatId: chat, from: chat, to: "6281100000000@c.us", body: text, type: "chat", fromMe: false, timestamp: Math.floor(when.getTime() / 1000), ...o.data },
    };
  };
  const urls: string[] = [];
  const transport = async (request: { url: string }) => {
    urls.push(request.url);
    return { status: 201, body: JSON.stringify({ messageId: `m-${urls.length}` }), headers: {} };
  };
  /** One message in, at `at`, answered through `sender`. */
  const say = (number: string, text: string, sender: MessageSender | null, o: { session?: string; at?: Date; id?: string; data?: Record<string, unknown> } = {}) => {
    const body = delivery(number, text, o);
    const raw = JSON.stringify(body);
    const signature = `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
    return handleOpenWaInbound(db, { signature, body, raw }, ENV, o.at ?? T0, { sender, senderNames: names }, transport as never);
  };
  const member = async (m: Menu, number: string, o: { points?: number; name?: string | null; consent?: boolean } = {}) => {
    const customerId = (await identifyCustomer(crm, m.merchantId, { phone: number, name: o.name === undefined ? "Rani Putri" : (o.name ?? undefined) }, T0))!.customerId;
    if (o.points) await adjustPoints(crm, { merchantId: m.merchantId, customerId, points: o.points, note: "Saldo awal", membershipId: randomUUID(), now: minutes(-60) });
    if (o.consent) await recordConsent(crm, m.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
    return customerId;
  };
  const voucher = async (m: Menu, customerId: string, input: Partial<VoucherProgramInput> = {}) => {
    const programId = await saveVoucherProgram(crm, m.merchantId, null, { ...voucherBase, ...input });
    return db.transaction().execute((trx) => issueVoucher(crmDb(trx) as never, { merchantId: m.merchantId, programId, customerId, reason: "manual", now: minutes(-30) }));
  };
  const consent = async (m: Menu, customerId: string) =>
    (await db.selectFrom("crm_current_consents").select(["granted", "source"]).where("merchant_id", "=", m.merchantId).where("customer_id", "=", customerId).where("channel", "=", "whatsapp").where("purpose", "=", "marketing").executeTakeFirst()) ?? null;
  const eventOf = async (id: string) =>
    db.selectFrom("whatsapp_inbound_events").select(["outcome", "merchant_id", "reply_key", "reply_status", "payload"]).where("provider_message_id", "=", id).executeTakeFirstOrThrow();
  const setSwitch = (m: Menu, on: boolean) => setWaRepliesOn(db, m.merchantId, on);

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    kopi = await seedMerchant(db, "kopi-tiga");
    teh = await seedMerchant(db, "teh-dua");
    await ensureProgram(crm, kopi.merchantId);
    await ensureProgram(crm, teh.merchantId);
    ownChannelId = (await db.insertInto("whatsapp_channels").values({ merchant_id: kopi.merchantId, session_id: OWN, state: "connected" }).returning("id").executeTakeFirstOrThrow()).id;
    sharedChannelId = (await db.insertInto("whatsapp_channels").values({ session_id: SHARED, state: "connected" }).returning("id").executeTakeFirstOrThrow()).id;
  });
  afterAll(async () => {
    await db?.destroy();
  });

  describe("POIN, STEMPEL, VOUCHER", () => {
    it("answers POIN with the first name, points and vouchers, to the number that wrote, and proves nothing", async () => {
      const number = phone();
      const customerId = await member(kopi, number, { points: 120 });
      await voucher(kopi, customerId);
      const sender = new Capture();
      const id = randomUUID();
      expect(await say(number, "POIN", sender, { id })).toEqual({ status: 200, outcome: "keyword_answered", reply: "sent" });
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]).toMatchObject({ to: number, channel: "whatsapp", purpose: "transactional", body: "Halo Kak Rani. Di *Kopi Tiga* poin Kakak *120* (senilai Rp12.000). Voucher aktif: 1. Balas TUKAR untuk lihat hadiah." });
      // Only a first name, points and a count: no full number, no email, no surname, no voucher code.
      const body = sender.sent[0].body!;
      expect(body).not.toMatch(/Putri|@|\+62|62813|[A-Z0-9]{8}/);
      expect(await eventOf(id)).toMatchObject({ outcome: "keyword_answered", merchant_id: kopi.merchantId, reply_key: "points", reply_status: "sent", payload: expect.not.objectContaining({ text: expect.anything() }) });
      // A message proves no number (D1): nothing is marked verified, no guest session starts.
      expect((await db.selectFrom("crm_identities").select("verified_at").where("merchant_id", "=", kopi.merchantId).where("value", "=", number).executeTakeFirstOrThrow()).verified_at).toBeNull();
      expect(await db.selectFrom("crm_guest_sessions").select("phone").where("phone", "=", number).execute()).toEqual([]);
    });

    it("answers STEMPEL as POIN, and a number with no name without one", async () => {
      const number = phone();
      await member(kopi, number, { points: 50, name: null });
      const sender = new Capture();
      await say(number, " Stempel! ", sender);
      expect(sender.bodies).toEqual(["Halo Kak. Di *Kopi Tiga* poin Kakak *50* (senilai Rp5.000). Voucher aktif: 0. Balas TUKAR untuk lihat hadiah."]);
    });

    it("answers a stamp card in stamp mode with the reward it ends in", async () => {
      const number = phone();
      await member(teh, number);
      const reward = await saveVoucherProgram(crm, teh.merchantId, null, { ...voucherBase, name: "Gratis 1 Es Teh Lemon", discountType: "free_dish", value: 0, freeDishId: teh.dishes["Es Teh Lemon"].id });
      await db.updateTable("crm_programs").set({ mode: "stamps", stamp_reward_program_id: reward }).where("merchant_id", "=", teh.merchantId).execute();
      const sender = new Capture();
      await say(number, "POIN", sender);
      expect(sender.bodies).toEqual(["Halo Kak Rani. Di *Teh Dua* stempel Kakak *0 dari 9*, 9 lagi dapat Gratis 1 Es Teh Lemon. Voucher aktif: 0."]);
      await db.updateTable("crm_programs").set({ mode: "points", stamp_reward_program_id: null }).where("merchant_id", "=", teh.merchantId).execute();
    });

    it("answers VOUCHER without the code, and says so when there is none", async () => {
      const number = phone();
      const customerId = await member(kopi, number);
      const sender = new Capture();
      await say(number, "VOUCHER", sender);
      expect(sender.bodies).toEqual(["Belum ada voucher aktif di Kopi Tiga."]);
      const issued = await voucher(kopi, customerId);
      await say(number, "voucher", sender, { at: minutes(1) });
      expect(sender.bodies[1]).toBe("Voucher aktif di Kopi Tiga: 1. Diskon Rp10.000, berlaku sampai 3 Des. Tunjukkan nomor HP Kakak di kasir.");
      expect(sender.bodies[1]).not.toContain(issued.code);
    });

    it("says a number no merchant knows is not registered, and creates no profile", async () => {
      const number = phone();
      const sender = new Capture();
      const id = randomUUID();
      expect(await say(number, "POIN", sender, { id })).toMatchObject({ outcome: "keyword_answered", reply: "sent" });
      expect(sender.bodies).toEqual(["Nomor ini belum terdaftar di toko mana pun yang kami layani."]);
      expect(await db.selectFrom("crm_identities").select("id").where("value", "=", number).execute()).toEqual([]);
      expect((await eventOf(id)).merchant_id).toBeNull();
    });

    it("does not read a sentence that only contains a keyword", async () => {
      const number = phone();
      await member(kopi, number, { points: 10 });
      const sender = new Capture();
      expect(await say(number, "poin saya berapa ya", sender)).toMatchObject({ outcome: "not_keyword" });
      expect(sender.bodies).toEqual(["Maaf, kami hanya mengerti POIN, VOUCHER, TUKAR, dan BANTUAN."]);
    });

    it("answers BANTUAN by mode, and names TUKAR only in points mode", async () => {
      const number = phone();
      await member(kopi, number);
      const sender = new Capture();
      await say(number, "bantuan", sender);
      expect(sender.bodies[0]).toBe("Kakak bisa kirim:\nPOIN: cek poin dan voucher\nVOUCHER: lihat voucher aktif\nTUKAR: tukar poin dengan hadiah\nBANTUAN: daftar ini\nBERHENTI: berhenti terima promo");
      await db.updateTable("crm_programs").set({ mode: "stamps" }).where("merchant_id", "=", kopi.merchantId).execute();
      await say(number, "BANTUAN", sender, { at: minutes(1) });
      expect(sender.bodies[1]).toBe("Kakak bisa kirim:\nSTEMPEL: cek kartu stempel\nVOUCHER: lihat voucher aktif\nBANTUAN: daftar ini\nBERHENTI: berhenti terima promo");
      await db.updateTable("crm_programs").set({ mode: "points" }).where("merchant_id", "=", kopi.merchantId).execute();
    });

    it("answers a YA in stamp mode with the stamp list (STEMPEL, no TUKAR), records nothing, and is not counted as a question", async () => {
      await db.updateTable("crm_programs").set({ mode: "stamps" }).where("merchant_id", "=", kopi.merchantId).execute();
      try {
        const number = phone();
        const customerId = await member(kopi, number);
        const sender = new Capture();
        await say(number, "YA", sender);
        expect(sender.bodies[0]).toMatch(/^Kata YA hanya berlaku setelah Kakak menerima struk dari kami\. Ini yang bisa Kakak kirim:\nSTEMPEL: /);
        expect(sender.bodies[0]).not.toMatch(/POIN:|TUKAR:/);
        const consents = await db.selectFrom("crm_consents").select("id").where("customer_id", "=", customerId).execute();
        expect(consents).toEqual([]);
      } finally {
        await db.updateTable("crm_programs").set({ mode: "points" }).where("merchant_id", "=", kopi.merchantId).execute();
      }
    });

    it("answers a YA with no struk behind it with the BANTUAN list, and records nothing", async () => {
      const number = phone();
      await member(kopi, number);
      const sender = new Capture();
      expect(classifyOutcome(await say(number, "YA", sender))).toBe("keyword_answered");
      expect(sender.bodies).toEqual(["Kata YA hanya berlaku setelah Kakak menerima struk dari kami. Ini yang bisa Kakak kirim:\nPOIN: cek poin dan voucher\nVOUCHER: lihat voucher aktif\nTUKAR: tukar poin dengan hadiah\nBANTUAN: daftar ini\nBERHENTI: berhenti terima promo"]);
    });
  });

  describe("the number from a list of merchants", () => {
    it("offers a numbered list when the number is at several merchants, and answers the one picked, once", async () => {
      const number = phone();
      await member(kopi, number, { points: 120 });
      await member(teh, number, { points: 30 });
      const sender = new Capture();
      await say(number, "POIN", sender);
      expect(sender.bodies[0]).toBe("Halo Kak Rani. Nomor ini terdaftar di 2 tempat. Balas angka 1-2 untuk pilih:\n1. Kopi Tiga\n2. Teh Dua");
      // The state keeps ids only: no name, no balance.
      const state = await db.selectFrom("whatsapp_chat_states").selectAll().where("peer", "=", number).executeTakeFirstOrThrow();
      expect(state.options).toEqual([kopi.merchantId, teh.merchantId]);
      // Ids are random hex and may hold "120" by chance, so they are taken out before looking for a balance or a name.
      expect(JSON.stringify(state).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "")).not.toMatch(/Kopi|120/);
      const id = randomUUID();
      expect(await say(number, "2", sender, { at: minutes(1), id })).toMatchObject({ outcome: "keyword_answered", reply: "sent" });
      expect(sender.bodies[1]).toBe("Halo Kak Rani. Di *Teh Dua* poin Kakak *30* (senilai Rp3.000). Voucher aktif: 0. Balas TUKAR untuk lihat hadiah.");
      expect(await eventOf(id)).toMatchObject({ merchant_id: teh.merchantId, reply_key: "points" });
      // Used up: the same number again has no list.
      await say(number, "2", sender, { at: minutes(2) });
      expect(sender.bodies[2]).toBe("Tidak ada daftar yang sedang dibuka. Kirim POIN atau TUKAR untuk mulai.");
    });

    it("says STEMPEL in BANTUAN on the shared number only when every answering merchant is in stamp mode", async () => {
      const number = phone();
      await member(kopi, number);
      await member(teh, number);
      const sender = new Capture();
      const setMode = (m: Menu, mode: "points" | "stamps") => db.updateTable("crm_programs").set({ mode }).where("merchant_id", "=", m.merchantId).execute();
      await setMode(kopi, "stamps");
      await say(number, "BANTUAN", sender);
      expect(sender.bodies[0]).toContain("POIN: cek poin dan voucher");
      await setMode(teh, "stamps");
      await say(number, "BANTUAN", sender, { at: minutes(1) });
      expect(sender.bodies[1]).toContain("STEMPEL: cek kartu stempel");
      // A points merchant whose switch is off does not count: only the answering ones decide.
      await setMode(teh, "points");
      await setSwitch(teh, false);
      await say(number, "BANTUAN", sender, { at: minutes(2) });
      expect(sender.bodies[2]).toContain("STEMPEL: cek kartu stempel");
      await setSwitch(teh, true);
      await setMode(kopi, "points");
    });

    it("offers at most 9 merchants in one list, because the message offers 1-9 and the table allows no more", async () => {
      const number = phone();
      for (let i = 0; i < 10; i++) {
        const m = await seedMerchant(db, `batas-${i}`);
        await ensureProgram(crm, m.merchantId);
        await member(m, number);
      }
      const sender = new Capture();
      await say(number, "POIN", sender);
      expect(sender.bodies[0]).toContain("Balas angka 1-9 untuk pilih:");
      expect(sender.bodies[0]).not.toContain("10.");
      const state = await db.selectFrom("whatsapp_chat_states").select("options").where("peer", "=", number).executeTakeFirstOrThrow();
      expect(state.options as string[]).toHaveLength(9);
    });

    it("reads the memberships once per message, not once per step or per merchant", async () => {
      const number = phone();
      await member(kopi, number, { points: 120 });
      await member(teh, number, { points: 30 });
      const sender = new Capture();
      await say(number, "POIN", sender);
      const real = db;
      const seen: string[] = [];
      db = real.withPlugin({
        transformQuery: ({ node }) => {
          seen.push(JSON.stringify(node));
          return node;
        },
        transformResult: async ({ result }) => result,
      });
      try {
        // A number inside the list, and one outside it: each reads the switch and the merchants once.
        await say(number, "2", sender, { at: minutes(1) });
        const inside = seen.filter((q) => q.includes("wa_replies_on")).length;
        seen.length = 0;
        await say(number, "POIN", sender, { at: minutes(2) });
        seen.length = 0;
        await say(number, "7", sender, { at: minutes(3) });
        const outside = seen.filter((q) => q.includes("wa_replies_on")).length;
        expect({ inside, outside }).toEqual({ inside: 1, outside: 1 });
        // The customer's status comes with that read: no separate lookup per merchant for active members.
        expect(seen.filter((q) => q.includes("merged_into_id")).length).toBe(0);
      } finally {
        db = real;
      }
      expect(sender.bodies[sender.bodies.length - 1]).toContain("Balas angka 1-2");
    });

    it("lets a list lapse after 10 minutes, and shows it again for a number outside it", async () => {
      const number = phone();
      await member(kopi, number);
      await member(teh, number);
      const sender = new Capture();
      await say(number, "VOUCHER", sender);
      await say(number, "9", sender, { at: minutes(5) });
      expect(sender.bodies[1]).toBe(sender.bodies[0]);
      await say(number, "1", sender, { at: minutes(11) });
      expect(sender.bodies[2]).toBe("Pilihan tadi sudah tidak berlaku. Balas POIN untuk mulai lagi.");
      await say(number, "1", sender, { at: minutes(12) });
      expect(sender.bodies[3]).toBe("Tidak ada daftar yang sedang dibuka. Kirim POIN atau TUKAR untuk mulai.");
      // A lapsed number is not an unknown word.
      expect(sender.bodies.some((b) => b.startsWith("Maaf"))).toBe(false);
    });

    it("keeps the list of VOUCHER for VOUCHER, and drops the old list when a new keyword comes", async () => {
      const number = phone();
      const atKopi = await member(kopi, number);
      await member(teh, number);
      await voucher(kopi, atKopi);
      const sender = new Capture();
      await say(number, "VOUCHER", sender);
      await say(number, "1", sender, { at: minutes(1) });
      expect(sender.bodies[1]).toMatch(/^Voucher aktif di Kopi Tiga: 1\. Diskon Rp10\.000/);
      await say(number, "POIN", sender, { at: minutes(2) });
      await say(number, "BANTUAN", sender, { at: minutes(3) });
      // BANTUAN is no question about a merchant: the open list stays, one per sender.
      expect(await db.selectFrom("whatsapp_chat_states").select("id").where("peer", "=", number).execute()).toHaveLength(1);
    });

    it("answers a number that has no list as such, not as an unknown word", async () => {
      const number = phone();
      await member(kopi, number);
      const sender = new Capture();
      const id = randomUUID();
      await say(number, "2", sender, { id });
      expect(sender.bodies).toEqual(["Tidak ada daftar yang sedang dibuka. Kirim POIN atau TUKAR untuk mulai."]);
      expect(await eventOf(id)).toMatchObject({ outcome: "keyword_answered", reply_key: "no_list" });
    });

    it("lets the tick delete a list that ended", async () => {
      const number = phone();
      await member(kopi, number);
      await member(teh, number);
      await say(number, "POIN", new Capture());
      await pruneInboundEvents(db, minutes(5));
      expect(await db.selectFrom("whatsapp_chat_states").select("id").where("peer", "=", number).execute()).toHaveLength(1);
      await pruneInboundEvents(db, minutes(11));
      expect(await db.selectFrom("whatsapp_chat_states").select("id").where("peer", "=", number).execute()).toEqual([]);
    });
  });

  describe("a merchant's own number", () => {
    it("answers for that merchant only, without a list, from its own number", async () => {
      const number = phone();
      await member(kopi, number, { points: 120 });
      await member(teh, number, { points: 999 });
      const sender = new Capture();
      urls.length = 0;
      expect(await say(number, "POIN", sender, { session: OWN })).toMatchObject({ outcome: "keyword_answered", reply: "sent" });
      // It answered on its own session, not through the shared sender, and never named the other merchant.
      expect(sender.sent).toHaveLength(0);
      expect(urls).toHaveLength(1);
      expect(urls[0]).toContain(`/sessions/${OWN}/`);
      const row = await db.selectFrom("whatsapp_inbound_events").select(["merchant_id", "channel_id"]).where("from_phone", "=", number).executeTakeFirstOrThrow();
      expect(row).toEqual({ merchant_id: kopi.merchantId, channel_id: ownChannelId });
    });

    it("says not registered for a number that is a customer elsewhere only", async () => {
      const number = phone();
      await member(teh, number, { points: 999 });
      const sender = new Capture();
      urls.length = 0;
      const id = randomUUID();
      await say(number, "POIN", sender, { session: OWN, id });
      expect(await eventOf(id)).toMatchObject({ reply_key: "unregistered", merchant_id: null });
      expect(urls).toHaveLength(1);
    });

    it("does not answer an unknown word there: staff may be chatting on that number", async () => {
      const number = phone();
      await member(kopi, number);
      urls.length = 0;
      expect(await say(number, "buka jam berapa ya", null, { session: OWN })).toEqual({ status: 200, outcome: "not_keyword" });
      expect(urls).toHaveLength(0);
    });
  });

  describe("the merchant's switch", () => {
    it("keeps silent for every keyword, a number and an unknown word while it is off, but still serves BERHENTI", async () => {
      const number = phone();
      const customerId = await member(kopi, number, { points: 10, consent: true });
      await seedPromo(db, { merchantId: kopi.merchantId, customerId, phone: number, sentAt: minutes(-60) });
      await setSwitch(kopi, false);
      expect(await waRepliesOn(db, kopi.merchantId)).toBe(false);
      const sender = new Capture();
      const id = randomUUID();
      for (const [n, word] of ["POIN", "VOUCHER", "BANTUAN", "2", "halo kak"].entries()) {
        expect(await say(number, word, sender, { at: minutes(n), id: word === "POIN" ? id : undefined }), word).toEqual({ status: 200, outcome: n === 4 ? "switch_off" : "switch_off" });
      }
      expect(sender.sent).toHaveLength(0);
      expect(await eventOf(id)).toMatchObject({ outcome: "switch_off", reply_key: null });
      expect(await say(number, "BERHENTI", sender, { at: minutes(10) })).toMatchObject({ outcome: "promo_stopped", reply: "sent" });
      expect(sender.bodies).toEqual(["Baik, Anda tidak akan menerima promo lagi dari Kopi Tiga."]);
      expect(await consent(kopi, customerId)).toMatchObject({ granted: false });
      await setSwitch(kopi, true);
    });

    it("is off on a merchant's own number too, and silence does not tell it from 'not registered'", async () => {
      await setSwitch(kopi, false);
      const stranger = phone();
      const sender = new Capture();
      urls.length = 0;
      expect(await say(stranger, "POIN", sender, { session: OWN })).toMatchObject({ outcome: "switch_off" });
      expect(urls).toHaveLength(0);
      await setSwitch(kopi, true);
    });

    it("on the shared number serves the merchants whose switch is on and leaves out the others", async () => {
      const number = phone();
      await member(kopi, number, { points: 120 });
      await member(teh, number, { points: 30 });
      await setSwitch(teh, false);
      const sender = new Capture();
      await say(number, "POIN", sender);
      // One merchant left: no list, and no hint that another one exists.
      expect(sender.bodies).toEqual(["Halo Kak Rani. Di *Kopi Tiga* poin Kakak *120* (senilai Rp12.000). Voucher aktif: 0. Balas TUKAR untuk lihat hadiah."]);
      await setSwitch(teh, true);
    });

    it("is off for a programme that exists before the switch and on for one made after it", async () => {
      const later = await seedMerchant(db, "teh-baru");
      const row = () => db.selectFrom("crm_programs").select("wa_replies_on").where("merchant_id", "=", later.merchantId).executeTakeFirst();
      expect(await row()).toBeUndefined();
      await ensureProgram(crm, later.merchantId);
      expect((await row())?.wa_replies_on).toBe(true);
      expect(await waRepliesOn(db, "00000000-0000-0000-0000-000000000000")).toBe(false);
    });
  });

  describe("the unknown-word notice", () => {
    it("is said once a day to one sender and again the day after", async () => {
      const number = phone();
      const sender = new Capture();
      expect(await say(number, "halo, buka jam berapa ya?", sender)).toEqual({ status: 200, outcome: "not_keyword", reply: "sent" });
      expect(await say(number, "jadi buka jam berapa?", sender, { at: minutes(1) })).toEqual({ status: 200, outcome: "not_keyword" });
      expect(sender.bodies).toEqual(["Maaf, kami hanya mengerti POIN, VOUCHER, TUKAR, dan BANTUAN."]);
      expect(await say(number, "halo?", sender, { at: hours(25) })).toMatchObject({ reply: "sent" });
      expect(sender.sent).toHaveLength(2);
    });

    it("points a guest to the web chat of the branch where it is switched on", async () => {
      vi.stubEnv("ORDER_BASE_URL", "https://order.example.com");
      try {
        await setSwitch(kopi, true);
        const number = phone();
        await member(kopi, number);
        const web = (storeId: string, on: boolean) =>
          db.insertInto("robot_store_settings").values({ merchant_id: kopi.merchantId, store_id: storeId, web_enabled: on }).onConflict((oc) => oc.columns(["merchant_id", "store_id"]).doUpdateSet({ web_enabled: on })).execute();
        // No branch with the switch on: only the keyword list.
        const none = new Capture();
        await say(number, "halo, buka jam berapa?", none);
        expect(none.bodies[0]).not.toContain("https://");
        // One branch: its own link.
        await web(kopi.storeIds[0], true);
        const one = new Capture();
        await say(number, "halo lagi", one, { at: hours(25) });
        expect(one.bodies[0]).toContain("Ngobrol dengan Kak Servi di web, langsung ke cabangmu: https://order.example.com/order/kopi-tiga?store=TEBET&chat=1");
        // Two branches: the merchant's link, where the guest picks.
        await web(kopi.storeIds[1], true);
        const two = new Capture();
        await say(number, "halo lagi", two, { at: hours(50) });
        expect(two.bodies[0]).toContain("Ngobrol dengan Kak Servi di web, lalu pilih cabangmu di sana: https://order.example.com/order/kopi-tiga?chat=1");
        expect(two.bodies[0]).not.toContain("store=");
        // A random split hides the chat from the control arm, so no link goes out while it runs.
        await db.insertInto("robot_settings").values({ merchant_id: kopi.merchantId, offer_level: "soft", arm_control_pct: 50, arm_core_pct: 25, arm_full_pct: 25 }).onConflict((oc) => oc.column("merchant_id").doUpdateSet({ offer_level: "soft", arm_control_pct: 50, arm_core_pct: 25, arm_full_pct: 25 })).execute();
        const split = new Capture();
        await say(number, "halo lagi", split, { at: hours(80) });
        expect(split.bodies[0]).not.toContain("https://");
        await db.updateTable("robot_settings").set({ offer_level: "off" }).where("merchant_id", "=", kopi.merchantId).execute();
        // Asking to order gets the link alone.
        const order = new Capture();
        await say(number, "PESAN NOSTRO-TBT", order, { at: hours(110) });
        expect(order.bodies[0]).toBe("Mau pesan atau lihat menu? Ngobrol dengan Kak Servi di web, lalu pilih cabangmu di sana: https://order.example.com/order/kopi-tiga?chat=1");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("gives the day's notice back when it could not be sent", async () => {
      const number = phone();
      const sender = new Capture();
      sender.fail = true;
      expect(await say(number, "halo", sender)).toEqual({ status: 200, outcome: "not_keyword", reply: "failed" });
      sender.fail = false;
      expect(await say(number, "halo lagi", sender, { at: minutes(1) })).toMatchObject({ reply: "sent" });
    });
  });

  describe("the daily cap of 300 answers", () => {
    it("holds the keyword answers of a number that spent it, and never the BERHENTI family", async () => {
      const own = await db.insertInto("whatsapp_channels").values({ merchant_id: teh.merchantId, session_id: "teh-own", state: "connected" }).returning("id").executeTakeFirstOrThrow();
      await db
        .insertInto("rate_events")
        .values(Array.from({ length: 300 }, () => ({ kind: "wa_reply_day", subject: own.id, occurred_at: minutes(-10) })))
        .execute();
      const number = phone();
      const customerId = await member(teh, number, { consent: true });
      await seedPromo(db, { merchantId: teh.merchantId, customerId, phone: number, sentAt: minutes(-60) });
      urls.length = 0;
      const id = randomUUID();
      expect(await say(number, "POIN", null, { session: "teh-own", id })).toEqual({ status: 200, outcome: "keyword_answered" });
      expect(urls).toHaveLength(0);
      expect(await eventOf(id)).toMatchObject({ reply_key: "points", reply_status: "capped" });
      expect(await say(number, "BERHENTI", null, { session: "teh-own", at: minutes(1) })).toMatchObject({ outcome: "promo_stopped", reply: "sent" });
      expect(urls).toHaveLength(1);
      // A day later the cap has reset.
      expect(await say(number, "POIN", null, { session: "teh-own", at: hours(25) })).toMatchObject({ reply: "sent" });
    });
  });

  describe("Pertanyaan lewat WhatsApp bulan ini", () => {
    it("counts answered questions of the month for the merchant, not notices, BERHENTI, test customers or failed sends", async () => {
      const m = await seedMerchant(db, "hitung");
      await ensureProgram(crm, m.merchantId);
      const real = phone();
      const test = phone();
      const realId = await member(m, real, { points: 5, consent: true });
      await seedPromo(db, { merchantId: m.merchantId, customerId: realId, phone: real, sentAt: minutes(-60) });
      await addTestCustomer(crm, m.merchantId, { name: "Uji Coba", phone: test, email: "", whatsappConsent: false, emailConsent: false }, null, T0);
      const sender = new Capture();
      const base = await waQuestionsThisMonth(db, m.merchantId, minutes(30));
      expect(base).toBe(0);
      await say(real, "POIN", sender, { at: minutes(1) });
      await say(real, "VOUCHER", sender, { at: minutes(2) });
      await say(real, "BANTUAN", sender, { at: minutes(3) });
      await say(real, "halo?", sender, { at: minutes(4) });
      await say(test, "POIN", sender, { at: minutes(5) });
      sender.fail = true;
      await say(real, "POIN", sender, { at: minutes(6) });
      sender.fail = false;
      await say(real, "BERHENTI", sender, { at: minutes(7) });
      expect(await waQuestionsThisMonth(db, m.merchantId, minutes(30))).toBe(3);
      // The next month starts at zero, and another merchant's questions are not this one's.
      expect(await waQuestionsThisMonth(db, m.merchantId, new Date("2026-12-01T00:00:00Z"))).toBe(0);
      expect(await waQuestionsThisMonth(db, kopi.merchantId, new Date("2026-11-03T05:30:00Z"))).toBeGreaterThan(0);
    });
  });

  describe("BERHENTI withdraws the merchants that wrote over the shared number (D14)", () => {
    const stopped = async (m: Menu, customerId: string) => (await consent(m, customerId))?.granted === false;

    it("withdraws the sender of the last 30 days and the merchant with a promo still waiting, names both, and keeps the rest", async () => {
      const number = phone();
      const third = await seedMerchant(db, "roti-contoh");
      await ensureProgram(crm, third.merchantId);
      const atKopi = await member(kopi, number, { consent: true });
      const atTeh = await member(teh, number, { consent: true });
      const atRoti = await member(third, number, { consent: true });
      // Kopi sent over Servana's number 29 days ago; Teh has a promo that never left; Roti holds consent only.
      await seedPromo(db, { merchantId: kopi.merchantId, customerId: atKopi, phone: number, sentAt: new Date(T0.getTime() - 29 * DAY), channelId: sharedChannelId });
      const queuedAtTeh = await seedPromo(db, { merchantId: teh.merchantId, customerId: atTeh, phone: number, status: "queued" });
      const sender = new Capture();
      expect(await say(number, "BERHENTI", sender)).toEqual({ status: 200, outcome: "promo_stopped", reply: "sent" });
      expect(sender.bodies).toEqual(["Baik, Anda tidak akan menerima promo lagi dari Kopi Tiga dan Teh Dua."]);
      expect(await stopped(kopi, atKopi)).toBe(true);
      expect(await stopped(teh, atTeh)).toBe(true);
      // Roti never wrote to this number over Servana's and holds no promo for it: it keeps its consent.
      expect(await consent(third, atRoti)).toMatchObject({ granted: true });
      // The queue of the merchant that had one is cancelled in the same step.
      expect(await db.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("id", "=", queuedAtTeh).executeTakeFirstOrThrow()).toEqual({ status: "suppressed", suppressed_reason: "no_consent" });
    });

    it("cancels the promos of the guest at every merchant of the set, and no other guest's", async () => {
      const number = phone();
      const other = phone();
      const atKopi = await member(kopi, number, { consent: true });
      const atTeh = await member(teh, number, { consent: true });
      const bystander = await member(kopi, other, { consent: true });
      const q1 = await seedPromo(db, { merchantId: kopi.merchantId, customerId: atKopi, phone: number, status: "queued" });
      const q2 = await seedPromo(db, { merchantId: teh.merchantId, customerId: atTeh, phone: number, status: "queued" });
      const q3 = await seedPromo(db, { merchantId: kopi.merchantId, customerId: bystander, phone: other, status: "queued" });
      await say(number, "STOP", new Capture());
      const status = async (id: string) => (await db.selectFrom("crm_messages").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status;
      expect([await status(q1), await status(q2), await status(q3)]).toEqual(["suppressed", "suppressed", "queued"]);
    });

    it("leaves a promo already claimed to the dispatcher", async () => {
      const number = phone();
      const customerId = await member(kopi, number, { consent: true });
      const queued = await seedPromo(db, { merchantId: kopi.merchantId, customerId, phone: number, status: "queued" });
      await db.updateTable("crm_messages").set({ claimed_at: T0 }).where("id", "=", queued).execute();
      await say(number, "BERHENTI", new Capture());
      expect((await db.selectFrom("crm_messages").select("status").where("id", "=", queued).executeTakeFirstOrThrow()).status).toBe("queued");
    });

    it("does not reach a merchant that wrote 31 days ago, or over its own number, or to another guest", async () => {
      const number = phone();
      const atKopi = await member(kopi, number, { consent: true });
      const atTeh = await member(teh, number, { consent: true });
      await seedPromo(db, { merchantId: kopi.merchantId, customerId: atKopi, phone: number, sentAt: new Date(T0.getTime() - 31 * DAY), channelId: sharedChannelId });
      await seedPromo(db, { merchantId: teh.merchantId, customerId: atTeh, phone: number, sentAt: minutes(-60), channelId: ownChannelId });
      const sender = new Capture();
      expect(await say(number, "BERHENTI", sender)).toEqual({ status: 200, outcome: "unrecognised", reply: "sent" });
      expect(sender.bodies).toEqual(["Kami belum bisa mengenali nomor ini. Hubungi toko langsung."]);
      expect(await consent(kopi, atKopi)).toMatchObject({ granted: true });
      expect(await consent(teh, atTeh)).toMatchObject({ granted: true });
    });

    it("says it does not recognise the number once a day, and changes nothing", async () => {
      const number = phone();
      const sender = new Capture();
      expect(await say(number, "BERHENTI", sender)).toMatchObject({ outcome: "unrecognised", reply: "sent" });
      expect(await say(number, "STOP", sender, { at: minutes(1) })).toEqual({ status: 200, outcome: "unrecognised" });
      expect(sender.sent).toHaveLength(1);
      expect(await say(number, "STOP", sender, { at: hours(25) })).toMatchObject({ reply: "sent" });
    });

    it("on a merchant's own number withdraws that merchant only, whoever else wrote", async () => {
      const number = phone();
      const atKopi = await member(kopi, number, { consent: true });
      const atTeh = await member(teh, number, { consent: true });
      await seedPromo(db, { merchantId: teh.merchantId, customerId: atTeh, phone: number, sentAt: minutes(-60) });
      urls.length = 0;
      expect(await say(number, "BERHENTI", null, { session: OWN })).toMatchObject({ outcome: "promo_stopped", reply: "sent" });
      expect(await stopped(kopi, atKopi)).toBe(true);
      expect(await consent(teh, atTeh)).toMatchObject({ granted: true });
      expect(urls[0]).toContain(`/sessions/${OWN}/`);
    });

    it("STOP SEMUA takes the same set, and holds account messages of those merchants only", async () => {
      const number = phone();
      const atKopi = await member(kopi, number, { consent: true });
      const atTeh = await member(teh, number, { consent: true });
      await seedPromo(db, { merchantId: kopi.merchantId, customerId: atKopi, phone: number, sentAt: minutes(-60), channelId: sharedChannelId });
      const sender = new Capture();
      expect(await say(number, "stop semua", sender)).toMatchObject({ outcome: "promo_stopped", reply: "sent" });
      const account = (m: Menu, id: string) =>
        db.selectFrom("crm_current_consents").select("granted").where("merchant_id", "=", m.merchantId).where("customer_id", "=", id).where("channel", "=", "whatsapp").where("purpose", "=", "account").executeTakeFirst();
      expect((await account(kopi, atKopi))?.granted).toBe(false);
      expect(await account(teh, atTeh)).toBeUndefined();
      expect(await consent(teh, atTeh)).toMatchObject({ granted: true });
    });
  });

  describe("migration 0119", () => {
    it("turns the switch off for rows that exist and on for rows made after it", async () => {
      // The migration's own two ALTER statements, run on a scratch table that already holds a row.
      const text = await readFile(path.join(process.cwd(), "db/migrations/0119_whatsapp_replies.sql"), "utf8");
      const alters = text.match(/ALTER TABLE crm_programs[^;]+;/g)!.map((statement) => statement.replace("crm_programs", "wa_probe"));
      expect(alters).toHaveLength(2);
      await db.transaction().execute(async (trx) => {
        await sql`CREATE TEMP TABLE wa_probe (id int PRIMARY KEY) ON COMMIT DROP`.execute(trx);
        await sql`INSERT INTO wa_probe VALUES (1)`.execute(trx);
        for (const statement of alters) await sql.raw(statement).execute(trx);
        await sql`INSERT INTO wa_probe VALUES (2)`.execute(trx);
        const rows = await sql<{ id: number; wa_replies_on: boolean }>`SELECT id, wa_replies_on FROM wa_probe ORDER BY id`.execute(trx);
        expect(rows.rows).toEqual([{ id: 1, wa_replies_on: false }, { id: 2, wa_replies_on: true }]);
      });
    });

    it("makes the switch off for a merchant that existed before the migration, whenever its programme row is made", async () => {
      // An old merchant has no programme row until its first order; the row made then must not start on.
      const old = await seedMerchant(db, "kedai-lama");
      await db.updateTable("merchants").set({ created_at: new Date("2026-01-01T00:00:00Z") }).where("id", "=", old.merchantId).execute();
      await ensureProgram(crm, old.merchantId);
      expect(await waRepliesOn(db, old.merchantId)).toBe(false);
      // A merchant made after it starts on.
      const fresh = await seedMerchant(db, "kedai-baru");
      await ensureProgram(crm, fresh.merchantId);
      expect(await waRepliesOn(db, fresh.merchantId)).toBe(true);
      // The owner's choice is an update, which the trigger never touches.
      await setWaRepliesOn(db, old.merchantId, true);
      expect(await waRepliesOn(db, old.merchantId)).toBe(true);
    });

    it("keeps one open question per sender and only the kinds and sizes it knows", async () => {
      const peer = phone();
      const row = { channel_id: sharedChannelId, peer, kind: "pick_merchant_points", options: JSON.stringify([kopi.merchantId]), expires_at: minutes(10) };
      await db.insertInto("whatsapp_chat_states").values(row).execute();
      await expect(db.insertInto("whatsapp_chat_states").values(row).execute()).rejects.toThrow();
      await expect(db.insertInto("whatsapp_chat_states").values({ ...row, peer: phone(), kind: "pick_anything" }).execute()).rejects.toThrow();
      await expect(db.insertInto("whatsapp_chat_states").values({ ...row, peer: phone(), options: JSON.stringify([]) }).execute()).rejects.toThrow();
      await expect(db.insertInto("whatsapp_chat_states").values({ ...row, peer: "08123" }).execute()).rejects.toThrow();
    });
  });

  describe("only the sender is answered", () => {
    it("never answers a group, whatever shape, and never to a chat id taken from the body", async () => {
      const number = phone();
      await member(kopi, number, { points: 777 });
      const sender = new Capture();
      const group = "120363000000000001@g.us";
      for (const data of [{ from: group, chatId: group }, { chatId: group }, { isGroup: true }, { participant: `${number.slice(1)}@c.us` }]) {
        const result = await say(number, "POIN", sender, { data });
        expect(result.reply).toBeUndefined();
      }
      expect(sender.sent).toHaveLength(0);
      // A forged chatId in the body does not redirect the answer: it is built from the parsed number.
      await say(number, "POIN", sender, { id: randomUUID(), data: { chatId: `${number.slice(1)}@c.us`, to: group } });
      expect(sender.sent.map((m) => m.to)).toEqual([number]);
    });
  });
});

const classifyOutcome = (result: { outcome: string }) => result.outcome;
