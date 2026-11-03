import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { ensureProgram } from "@/server/crm/program";
import { adjustPoints } from "@/server/crm/points";
import { identifyCustomer } from "@/server/crm/customers";
import { saveVoucherProgram, type VoucherProgramInput } from "@/server/crm/vouchers";
import { FakeMessageSender, type MessageSender } from "@/server/crm/sender";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

/* TUKAR and LANJUT over WhatsApp (#745 part d1): the list, the pick, the code, and what must never happen. */

vi.mock("server-only", () => ({}));
const { handleOpenWaInbound } = await import("@/server/whatsapp/inbound/router");
const { pruneInboundEvents } = await import("@/server/owner-summary/reply");

const T0 = new Date("2026-11-04T03:00:00Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);
const SECRET = "whk-0123456789abcdef0123456789";
const SHARED = "servana-shared";
const ENV = { NODE_ENV: "test", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: SHARED, OPENWA_WEBHOOK_SECRET: SECRET };

class Capture extends FakeMessageSender {
  get bodies() {
    return this.sent.map((m) => m.body);
  }
}

describe.skipIf(!testDatabaseUrl)("TUKAR and LANJUT against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let kopi: Menu;
  let teh: Menu;
  let seq = 0;
  const phone = () => `+62813770${String(++seq).padStart(5, "0")}`;
  const reward = (cost: number, name: string): VoucherProgramInput => ({
    name,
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
    pointsCost: cost,
    minTierRank: 0,
    isActive: true,
  });
  const names = async () => ({ fallback: "Kopi Tiga", byStore: {} });

  const say = async (number: string, text: string, sender: MessageSender, at: Date) => {
    const id = randomUUID();
    const chat = `${number.slice(1)}@c.us`;
    const body = {
      event: "message.received",
      timestamp: at.toISOString(),
      sessionId: SHARED,
      idempotencyKey: id,
      deliveryId: randomUUID(),
      data: { id, chatId: chat, from: chat, to: "6281100000000@c.us", body: text, type: "chat", fromMe: false, timestamp: Math.floor(at.getTime() / 1000) },
    };
    const raw = JSON.stringify(body);
    const signature = `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
    return handleOpenWaInbound(db, { signature, body, raw }, ENV, at, { sender, senderNames: names }, async () => ({ status: 201, body: JSON.stringify({ messageId: "m" }), headers: {} }) as never);
  };
  const joined = async (m: Menu, number: string, points: number) => {
    const customerId = (await identifyCustomer(crm, m.merchantId, { phone: number, name: "Rani Putri" }, T0))!.customerId;
    if (points) await adjustPoints(crm, { merchantId: m.merchantId, customerId, points, note: "Saldo awal", membershipId: randomUUID(), now: minutes(-60) });
    return customerId;
  };
  const balance = async (m: Menu, customerId: string) => (await db.selectFrom("crm_customers").select("points_balance").where("merchant_id", "=", m.merchantId).where("id", "=", customerId).executeTakeFirstOrThrow()).points_balance as unknown as number;
  const codes = (m: Menu, customerId: string) => db.selectFrom("crm_wa_redeem_codes").selectAll().where("merchant_id", "=", m.merchantId).where("customer_id", "=", customerId).orderBy("created_at").execute();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    kopi = await seedMerchant(db, "kopi-tiga");
    teh = await seedMerchant(db, "teh-dua");
    await ensureProgram(crm, kopi.merchantId);
    await ensureProgram(crm, teh.merchantId);
    await db.insertInto("whatsapp_channels").values({ session_id: SHARED, state: "connected" }).execute();
    await saveVoucherProgram(crm, kopi.merchantId, null, reward(50, "Gratis 1 Kopi Susu"));
    await saveVoucherProgram(crm, kopi.merchantId, null, reward(80, "Gratis 1 Croissant"));
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("walks TUKAR, a number and LANJUT to one code, and takes no points", async () => {
    const number = phone();
    const customerId = await joined(kopi, number, 120);
    const sender = new Capture();
    await say(number, "TUKAR", sender, T0);
    expect(sender.bodies[0]).toBe("Hadiah yang bisa Kakak tukar di *Kopi Tiga* (poin Kakak *120*):\n1. Gratis 1 Kopi Susu, 50 poin\n2. Gratis 1 Croissant, 80 poin\nBalas angka untuk memilih.");
    await say(number, "1", sender, minutes(1));
    expect(sender.bodies[1]).toBe("Tukar *Gratis 1 Kopi Susu* dengan 50 poin? Balas *LANJUT* dalam 10 menit untuk membuat kodenya. Poin baru dikurangi saat kode dipakai di kasir.");
    await say(number, "LANJUT", sender, minutes(2));
    const [code] = await codes(kopi, customerId);
    expect(sender.bodies[2]).toBe(`Kode tukar Kakak: *${code.code}*. Gratis 1 Kopi Susu di Kopi Tiga. Berlaku 15 menit, sampai 10.17. Tunjukkan kode ini di kasir. Poin Kakak 120, berkurang 50 saat kode dipakai.`);
    expect(code.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(code.points_cost).toBe(50);
    expect(code.store_id).not.toBeNull();
    expect(Number(await balance(kopi, customerId))).toBe(120);
    // Nothing of the code is kept in the event rows.
    const events = await db.selectFrom("whatsapp_inbound_events").selectAll().execute();
    expect(JSON.stringify(events)).not.toContain(code.code);
  });

  it("makes one code for LANJUT twice, and answers the second with the code that still holds", async () => {
    const number = phone();
    const customerId = await joined(kopi, number, 120);
    const sender = new Capture();
    await say(number, "TUKAR", sender, T0);
    await say(number, "2", sender, minutes(1));
    await say(number, "LANJUT", sender, minutes(2));
    await say(number, "LANJUT", sender, minutes(3));
    const all = await codes(kopi, customerId);
    expect(all).toHaveLength(1);
    expect(sender.bodies[3]).toBe(`Kode *${all[0].code}* masih berlaku sampai 10.17. Tunjukkan di kasir.`);
  });

  it("lets a new code cancel the old one: one live code per guest per merchant", async () => {
    const number = phone();
    const customerId = await joined(kopi, number, 200);
    const sender = new Capture();
    for (const [i, pick] of ["1", "2"].entries()) {
      if (i === 1) await say(number, "TUKAR", sender, minutes(i * 3 - 0.5)); // the warning, not the list
      await say(number, "TUKAR", sender, minutes(i * 3));
      await say(number, pick, sender, minutes(i * 3 + 1));
      await say(number, "LANJUT", sender, minutes(i * 3 + 2));
    }
    const all = await codes(kopi, customerId);
    expect(all).toHaveLength(2);
    expect(all[0].cancelled_at).not.toBeNull();
    expect(all[1].cancelled_at).toBeNull();
    expect(all.filter((c) => c.cancelled_at === null && c.used_at === null)).toHaveLength(1);
  });

  it("shows a live code first on TUKAR (Q-CRM-22, S20), and the rewards only on the second TUKAR", async () => {
    const number = phone();
    const customerId = await joined(kopi, number, 120);
    const sender = new Capture();
    await say(number, "TUKAR", sender, T0);
    await say(number, "1", sender, minutes(1));
    await say(number, "LANJUT", sender, minutes(2));
    const [code] = await codes(kopi, customerId);
    await say(number, "TUKAR", sender, minutes(5));
    expect(sender.bodies[3]).toBe(`Kakak masih punya kode tukar *${code.code}*, berlaku sampai 10.17 (sisa 12 menit). Kode baru membatalkan kode ini. Balas TUKAR sekali lagi untuk lihat hadiah.`);
    expect(sender.bodies[3]).not.toContain("Balas angka");
    await say(number, "TUKAR", sender, minutes(6));
    expect(sender.bodies[4]).toContain("Balas angka untuk memilih.");
    // The warning is not a list: a number after it finds none, and the code is untouched.
    await say(number, "TUKAR", sender, minutes(7));
    await say(number, "LANJUT", sender, minutes(8));
    expect(sender.bodies.at(-1)).toBe(`Kode *${code.code}* masih berlaku sampai 10.17. Tunjukkan di kasir.`);
    expect((await codes(kopi, customerId)).filter((c) => c.cancelled_at === null)).toHaveLength(1);
  });

  it("does not let a lapsed or unasked LANJUT make a code, and a number from another sender has no list", async () => {
    const number = phone();
    const customerId = await joined(kopi, number, 120);
    const sender = new Capture();
    await say(number, "LANJUT", sender, T0);
    expect(sender.bodies[0]).toBe("Tidak ada daftar yang sedang dibuka. Kirim POIN atau TUKAR untuk mulai.");
    await say(number, "TUKAR", sender, minutes(1));
    await say(number, "1", sender, minutes(2));
    await say(number, "LANJUT", sender, minutes(13));
    expect(sender.bodies[3]).toBe("Pilihan tadi sudah tidak berlaku. Balas POIN untuk mulai lagi.");
    expect(await codes(kopi, customerId)).toHaveLength(0);
    // Somebody else's number cannot continue this one's question.
    const other = phone();
    await joined(kopi, other, 120);
    await say(number, "TUKAR", sender, minutes(20));
    await say(number, "1", sender, minutes(21));
    await say(other, "LANJUT", sender, minutes(22));
    expect(sender.bodies.at(-1)).toBe("Tidak ada daftar yang sedang dibuka. Kirim POIN atau TUKAR untuk mulai.");
    expect(await codes(kopi, customerId)).toHaveLength(0);
  });

  it("reads the balance again at the number and at LANJUT: points that changed stop the code", async () => {
    const number = phone();
    const customerId = await joined(kopi, number, 80);
    const sender = new Capture();
    await say(number, "TUKAR", sender, T0);
    await adjustPoints(crm, { merchantId: kopi.merchantId, customerId, points: -40, note: "Dipakai di tempat lain", membershipId: randomUUID(), now: minutes(1) });
    await say(number, "2", sender, minutes(2));
    expect(sender.bodies[1]).toBe("Poin Kakak 40, hadiah ini butuh 80.");
    const second = phone();
    const secondId = await joined(kopi, second, 100);
    await say(second, "TUKAR", sender, minutes(3));
    await say(second, "1", sender, minutes(4));
    await adjustPoints(crm, { merchantId: kopi.merchantId, customerId: secondId, points: -60, note: "Dipakai lagi", membershipId: randomUUID(), now: minutes(5) });
    await say(second, "LANJUT", sender, minutes(6));
    expect(sender.bodies.at(-1)).toBe("Poin Kakak 40, hadiah ini butuh 50.");
    expect(await codes(kopi, secondId)).toHaveLength(0);
    expect(await codes(kopi, customerId)).toHaveLength(0);
  });

  it("says what is missing when no reward is within reach, and gives a stamp card no code", async () => {
    const number = phone();
    const customerId = await joined(kopi, number, 20);
    const sender = new Capture();
    await say(number, "TUKAR", sender, T0);
    expect(sender.bodies[0]).toBe("Belum ada hadiah yang cukup dengan poin Kakak. Gratis 1 Kopi Susu butuh 50 poin, poin Kakak 20.");
    const stampNumber = phone();
    await ensureProgram(crm, teh.merchantId);
    await db.updateTable("crm_programs").set({ mode: "stamps" }).where("merchant_id", "=", teh.merchantId).execute();
    const tehCustomer = await joined(teh, stampNumber, 0);
    await say(stampNumber, "TUKAR", sender, minutes(1));
    expect(sender.bodies[1]).toBe("Di Kopi Tiga hadiah diambil lewat kartu stempel penuh. Tunjukkan nomor HP Kakak di kasir.");
    expect(await codes(teh, tehCustomer)).toHaveLength(0);
    expect(await codes(kopi, customerId)).toHaveLength(0);
    await db.updateTable("crm_programs").set({ mode: "points" }).where("merchant_id", "=", teh.merchantId).execute();
  });

  it("keeps silent while the merchant's switch is off, and counts TUKAR but not LANJUT as a question", async () => {
    const number = phone();
    await joined(kopi, number, 120);
    const sender = new Capture();
    await db.updateTable("crm_programs").set({ wa_replies_on: false }).where("merchant_id", "=", kopi.merchantId).execute();
    await say(number, "TUKAR", sender, T0);
    await say(number, "LANJUT", sender, minutes(1));
    expect(sender.sent).toHaveLength(0);
    await db.updateTable("crm_programs").set({ wa_replies_on: true }).where("merchant_id", "=", kopi.merchantId).execute();
    await say(number, "TUKAR", sender, minutes(2));
    await say(number, "1", sender, minutes(3));
    await say(number, "LANJUT", sender, minutes(4));
    const keys = (await db.selectFrom("whatsapp_inbound_events").select("reply_key").where("reply_status", "=", "sent").execute()).map((r) => r.reply_key);
    expect(keys).toContain("redeem");
    expect(keys).toContain("redeem_code");
  });

  it("sweeps codes 7 days after they ended, and never a live one", async () => {
    const number = phone();
    const customerId = await joined(kopi, number, 120);
    const sender = new Capture();
    await say(number, "TUKAR", sender, T0);
    await say(number, "1", sender, minutes(1));
    await say(number, "LANJUT", sender, minutes(2));
    await say(number, "TUKAR", sender, minutes(3));
    await say(number, "TUKAR", sender, minutes(4));
    await say(number, "2", sender, minutes(5));
    await say(number, "LANJUT", sender, minutes(6)); // the first code is replaced, the second is live
    const day = (n: number) => new Date(T0.getTime() + n * 86_400_000);
    await pruneInboundEvents(db, day(6));
    expect(await codes(kopi, customerId)).toHaveLength(2);
    await pruneInboundEvents(db, day(8)); // replaced 8 days ago: gone; the live one lapsed 8 days ago too, so it goes with it
    expect(await codes(kopi, customerId)).toHaveLength(0);
    // A code still live is kept whatever the clock of the sweep says it is.
    await say(number, "TUKAR", sender, day(8));
    await say(number, "1", sender, new Date(day(8).getTime() + 60_000));
    await say(number, "LANJUT", sender, new Date(day(8).getTime() + 120_000));
    await pruneInboundEvents(db, new Date(day(8).getTime() + 180_000));
    expect(await codes(kopi, customerId)).toHaveLength(1);
  });
});
