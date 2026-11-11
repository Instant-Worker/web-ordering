import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { dispatchDueMessages, saveTemplate } from "@/server/crm/messaging";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { OpenWaSessionDown } from "@/server/crm/providers/openwa";
import { ProviderError, type MessageSender, type OutgoingMessage } from "@/server/crm/sender";
import { PROMO_STOP_LINE, waGuardConfig } from "@/server/crm/wa-guard";
import { liveWhatsAppGuard, promoGate, promoGateView, touchWhatsAppContact, type WhatsAppGuard } from "@/server/crm/wa-sender-state";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * The OpenWA guards in the queue (ADR-071) against PostgreSQL: one promo per turn after a random
 * 30–90 s, the day's warm-up limit, 09.00–20.00 in the branch's time, receipts first and uncounted,
 * and the pause on failures or a dropped session.
 */

const T0 = new Date("2026-10-21T03:00:00Z"); // 10.00 WIB, a Wednesday
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

/** Sends, fails or drops the session as told, and records what went out. */
class Scripted implements MessageSender {
  readonly channels = ["whatsapp", "email"] as const;
  readonly sent: OutgoingMessage[] = [];
  mode: "ok" | "fail" | "down" = "ok";
  async send(message: OutgoingMessage) {
    if (this.mode === "down") throw new OpenWaSessionDown("OpenWA refused the message: Session not ready");
    if (this.mode === "fail") throw new ProviderError("OpenWA refused the message: not on WhatsApp", false);
    this.sent.push(message);
    return { providerMessageId: `wa-${this.sent.length}-${message.id}` };
  }
}

describe.skipIf(!testDatabaseUrl)("OpenWA guards in the CRM queue", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  const templates: Record<string, { promo: string; account: string }> = {};
  let seq = 0;
  let key = "";
  /** Fixed randomness: every gap is 60 s. */
  const guard = (overrides: Partial<WhatsAppGuard> = {}): WhatsAppGuard => ({ config: waGuardConfig({}), senderKey: key, random: () => 0.5, ...overrides });

  const guest = async (m: Menu = menu, storeIndex?: number) => {
    const phone = `+62812990${String(++seq).padStart(5, "0")}`;
    const customerId = (await identifyCustomer(crm, m.merchantId, { phone }, T0))!.customerId;
    await recordConsent(crm, m.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
    // The guest wrote to our number first; without it no promo goes (ADR-071).
    await touchWhatsAppContact(crm, phone, T0);
    if (storeIndex !== undefined) await applyOrderSnapshot(crm, orderSnapshot(m, { phone, lines: [{ dish: "Kopi Susu" }], storeIndex, at: T0 }), T0, { rewardOnSale: ALWAYS_ON_SALE });
    return { customerId, phone };
  };
  let tick = 0;
  /** Each message is due a millisecond after the previous one, so the queue order is the order written here. */
  const queue = async (purpose: "marketing" | "transactional", m: Menu = menu, who?: { customerId: string; phone: string }, sendAfter = new Date(T0.getTime() + ++tick)) => {
    const g = who ?? (await guest(m));
    const t = templates[m.merchantId];
    return (
      await db
        .insertInto("crm_messages")
        .values({
          merchant_id: m.merchantId,
          customer_id: g.customerId,
          template_id: purpose === "marketing" ? t.promo : t.account,
          channel: "whatsapp",
          purpose,
          dedupe_key: randomUUID(),
          to_address: g.phone,
          body: purpose === "marketing" ? "Halo Kak Rani, ada kabar baru dari Nostro nih." : "Struk pesanan A-12 (Rp45.000) bisa dilihat di https://servana.example/r/abc ya.",
          send_after: sendAfter,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  };
  const statusOf = async (id: string) => (await db.selectFrom("crm_messages").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status;
  const senderRow = () => db.selectFrom("crm_whatsapp_senders").selectAll().where("sender_key", "=", key).executeTakeFirstOrThrow();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
    other = await seedMerchant(db, "kopi-lain");
    for (const m of [menu, other]) {
      const save = (name: string, purpose: "marketing" | "transactional") =>
        saveTemplate(crm, m.merchantId, null, { name, channel: "whatsapp", purpose, subject: null, body: "Halo {{nama}}", providerTemplateName: null });
      templates[m.merchantId] = { promo: await save("Promo WA", "marketing"), account: await save("Struk WA", "transactional") };
    }
    await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).execute();
  });

  beforeEach(async () => {
    // Each case starts with an empty queue and a number of its own.
    await db.deleteFrom("crm_messages").where("status", "=", "queued").execute();
    key = `session-${randomUUID()}`;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("sends receipts first and all at once, and one promo per turn after a random gap", async () => {
    const promos = [await queue("marketing"), await queue("marketing"), await queue("marketing")];
    const receipts = [await queue("transactional"), await queue("transactional")];
    const sender = new Scripted();
    expect(await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 3 });
    expect(sender.sent.map((m) => m.id).slice(0, 2).sort()).toEqual([...receipts].sort());
    expect(sender.sent[2].id).toBe(promos[0]);
    // 30 s later the 60 s gap is still running: nothing; at 61 s the next promo goes.
    expect(await dispatchDueMessages(crm, sender, new Date(at(1).getTime() + 30_000), 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 0 });
    expect(await dispatchDueMessages(crm, sender, new Date(at(1).getTime() + 61_000), 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 1 });
    expect(sender.sent.map((m) => m.id)).toEqual([...sender.sent.slice(0, 3).map((m) => m.id), promos[1]]);
    expect(await statusOf(promos[2])).toBe("queued");
    // Receipts are not counted toward the day's limit.
    expect((await senderRow()).promo_count).toBe(2);
  });

  it("never sends a promo to a number that did not write first, and the day's limit still holds for the ones that did", async () => {
    const silent = { ...(await guest()), phone: "+628129901234" };
    const silentCustomer = (await identifyCustomer(crm, menu.merchantId, { phone: silent.phone }, T0))!.customerId;
    await recordConsent(crm, menu.merchantId, silentCustomer, "whatsapp", true, "checkout", null, T0);
    const unsolicited = await queue("marketing", menu, { customerId: silentCustomer, phone: silent.phone });
    const receipt = await queue("transactional", menu, { customerId: silentCustomer, phone: silent.phone });
    const wrote = await queue("marketing");
    const sender = new Scripted();
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() });
    // The receipt to the silent number goes (a transactional message); its promo does not, and takes no turn of the day.
    expect(sender.sent.map((m) => m.id).sort()).toEqual([receipt, wrote].sort());
    const row = await db.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("id", "=", unsolicited).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: "suppressed", suppressed_reason: "not_messaged_first" });
    expect((await senderRow()).promo_count).toBe(1);
    // A reply from 91 days ago no longer counts.
    await touchWhatsAppContact(crm, silent.phone, T0);
    const stale = await queue("marketing", menu, { customerId: silentCustomer, phone: silent.phone }, new Date(T0.getTime() + 91 * 86_400_000));
    await dispatchDueMessages(crm, sender, new Date(T0.getTime() + 91 * 86_400_000 + 1000), 100, { whatsAppGuard: guard() });
    expect(await statusOf(stale)).toBe("suppressed");
  });

  it("ends every WhatsApp promo with the BERHENTI line, and never a receipt", async () => {
    const promo = await queue("marketing");
    const receipt = await queue("transactional");
    const sender = new Scripted();
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() });
    const sentPromo = sender.sent.find((m) => m.id === promo)!;
    expect(sentPromo.body).toBe(`Halo Kak Rani, ada kabar baru dari Nostro nih.\n\n${PROMO_STOP_LINE}`);
    expect(sender.sent.find((m) => m.id === receipt)!.body).not.toContain("BERHENTI");
    // The customer's history shows the promo as it went.
    const stored = await db.selectFrom("crm_messages").select("body").where("id", "=", promo).executeTakeFirstOrThrow();
    expect(stored.body).toBe(sentPromo.body);
  });

  it("adds the line even without the guards (the development fake), which does not pace promos", async () => {
    const promos = [await queue("marketing"), await queue("marketing")];
    const sender = new Scripted();
    expect(await dispatchDueMessages(crm, sender, at(1))).toMatchObject({ sent: 2 });
    expect(sender.sent.map((m) => m.id).sort()).toEqual([...promos].sort());
    expect(sender.sent.every((m) => m.body.endsWith(PROMO_STOP_LINE))).toBe(true);
  });

  it("stops at 30 promos on a new number's first day and carries the rest to the next day", async () => {
    const promos = [await queue("marketing"), await queue("marketing")];
    const sender = new Scripted();
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() });
    await db.updateTable("crm_whatsapp_senders").set({ promo_count: 30 }).where("sender_key", "=", key).execute();
    expect(await dispatchDueMessages(crm, sender, at(10), 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 0 });
    expect(await statusOf(promos[1])).toBe("queued");
    expect(await promoGateView(crm, waGuardConfig({}), key, at(10))).toEqual({ paused: false, stoppedForDay: false, capped: true, sentToday: 30, limitToday: 30 });
    // The next morning, 09.30 WIB, it goes without anyone doing anything.
    const tomorrow = new Date("2026-10-22T02:30:00Z");
    expect(await dispatchDueMessages(crm, sender, tomorrow, 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 1 });
    expect(await statusOf(promos[1])).toBe("sent");
    expect(await promoGateView(crm, waGuardConfig({}), key, tomorrow)).toMatchObject({ sentToday: 1, limitToday: 30 });
  });

  it("allows 100 in the second week and 200 after it", async () => {
    await queue("marketing");
    const sender = new Scripted();
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() });
    await db.updateTable("crm_whatsapp_senders").set({ first_promo_on: "2026-10-12", promo_count: 99 }).where("sender_key", "=", key).execute();
    await queue("marketing");
    expect(await dispatchDueMessages(crm, sender, at(5), 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 1 });
    await queue("marketing");
    expect(await dispatchDueMessages(crm, sender, at(10), 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 0 });
    await db.updateTable("crm_whatsapp_senders").set({ first_promo_on: "2026-10-01", promo_count: 199 }).where("sender_key", "=", key).execute();
    expect(await dispatchDueMessages(crm, sender, at(15), 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 1 });
    expect(await promoGateView(crm, waGuardConfig({}), key, at(15))).toMatchObject({ capped: true, sentToday: 200, limitToday: 200 });
  });

  it("holds promos outside 09.00–20.00 in the branch's time, while receipts still go", async () => {
    const promo = await queue("marketing");
    const receipt = await queue("transactional");
    const sender = new Scripted();
    const night = new Date("2026-10-21T14:00:00Z"); // 21.00 WIB
    expect(await dispatchDueMessages(crm, sender, night, 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 1 });
    expect(sender.sent.map((m) => m.id)).toEqual([receipt]);
    expect(await statusOf(promo)).toBe("queued");
  });

  it("reads the branch of the guest's last order: 08.30 in Jakarta is 09.30 in Makassar", async () => {
    const early = new Date("2026-10-21T00:00:00Z");
    const jakarta = await queue("marketing", menu, await guest(menu, 0), early);
    const makassar = await queue("marketing", menu, await guest(menu, 1), new Date(early.getTime() + 1));
    const timeZones = async () => ({ byStore: { [menu.storeIds[0]]: "Asia/Jakarta", [menu.storeIds[1]]: "Asia/Makassar" }, firstStoreId: menu.storeIds[0] });
    const sender = new Scripted();
    await dispatchDueMessages(crm, sender, new Date("2026-10-21T01:30:00Z"), 100, { whatsAppGuard: guard({ timeZones }) });
    expect(sender.sent.map((m) => m.id)).toEqual([makassar]);
    expect(await statusOf(jakarta)).toBe("queued");
  });

  it("finds an in-hours promo behind many that wait for their branch's hours (Hermes on #576)", async () => {
    const early = new Date("2026-10-21T00:00:00Z");
    // 120 Jakarta promos (08.30 WIB, before 09.00) queued ahead of one Makassar promo (09.30 WITA).
    const jakarta = await guest(menu, 0);
    for (let i = 0; i < 120; i++) await queue("marketing", menu, jakarta, new Date(early.getTime() + i));
    const makassar = await queue("marketing", menu, await guest(menu, 1), new Date(early.getTime() + 500));
    const timeZones = async () => ({ byStore: { [menu.storeIds[0]]: "Asia/Jakarta", [menu.storeIds[1]]: "Asia/Makassar" }, firstStoreId: menu.storeIds[0] });
    const sender = new Scripted();
    await dispatchDueMessages(crm, sender, new Date("2026-10-21T01:30:00Z"), 100, { whatsAppGuard: guard({ timeZones }) });
    expect(sender.sent.map((m) => m.id)).toEqual([makassar]);
  });

  it("pauses promos for every merchant on the number above 5% failures in an hour; receipts keep going", async () => {
    const sender = new Scripted();
    // 18 receipts sent fine, then two that fail: 2 of 20 is 10%.
    for (let i = 0; i < 18; i++) await queue("transactional");
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() });
    sender.mode = "fail";
    await queue("transactional");
    await queue("transactional");
    await dispatchDueMessages(crm, sender, at(2), 100, { whatsAppGuard: guard() });
    const paused = await senderRow();
    expect(paused).toMatchObject({ window_attempts: 20, window_failures: 2, paused_reason: "failure_rate" });
    expect(paused.paused_until).toEqual(at(62));

    sender.mode = "ok";
    const here = await queue("marketing");
    const there = await queue("marketing", other);
    const receipt = await queue("transactional");
    expect(await dispatchDueMessages(crm, sender, at(30), 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 1 });
    expect(sender.sent.at(-1)!.id).toBe(receipt);
    expect([await statusOf(here), await statusOf(there)]).toEqual(["queued", "queued"]);
    expect(await promoGateView(crm, waGuardConfig({}), key, at(30))).toMatchObject({ paused: true });
    // The receipt that went fine during the pause did not extend it, though the hour still holds 2 failures.
    expect((await senderRow()).paused_until).toEqual(at(62));

    // After the pause, promos start again with a clean hour; nothing was lost.
    expect(await dispatchDueMessages(crm, sender, at(63), 100, { whatsAppGuard: guard() })).toMatchObject({ sent: 1 });
    expect(await senderRow()).toMatchObject({ paused_reason: null, paused_until: null });
  });

  it("pauses promos at once when the OpenWA session drops, and keeps the message to retry", async () => {
    const promo = await queue("marketing");
    const sender = new Scripted();
    sender.mode = "down";
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() });
    expect(await senderRow()).toMatchObject({ paused_reason: "session_down", window_attempts: 1, window_failures: 1 });
    expect(await statusOf(promo)).toBe("queued");
    // A later receipt that still hits the dropped session extends the pause rather than ending it.
    sender.mode = "down";
    await queue("transactional");
    await dispatchDueMessages(crm, sender, at(50), 100, { whatsAppGuard: guard() });
    expect((await senderRow()).paused_until).toEqual(at(110));
  });

  it("after a pause, tries promos again only once OpenWA says the session is connected (PM CRM)", async () => {
    const promo = await queue("marketing");
    const sender = new Scripted();
    sender.mode = "down";
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: guard() });
    expect(await senderRow()).toMatchObject({ paused_reason: "session_down", paused_until: at(61) });
    sender.mode = "ok";
    // The hour is over but the session is still not ready: the pause runs another 60 minutes.
    let probes = 0;
    const notReady = guard({ sessionReady: async () => (probes++, false) });
    expect(await dispatchDueMessages(crm, sender, at(62), 100, { whatsAppGuard: notReady })).toMatchObject({ sent: 0 });
    expect(probes).toBe(1);
    expect(await senderRow()).toMatchObject({ paused_reason: "session_down", paused_until: at(122) });
    expect(await statusOf(promo)).toBe("queued");
    // While the pause runs, OpenWA is not asked at all.
    await dispatchDueMessages(crm, sender, at(90), 100, { whatsAppGuard: notReady });
    expect(probes).toBe(1);
    // Connected again: the promo goes.
    expect(await dispatchDueMessages(crm, sender, at(123), 100, { whatsAppGuard: guard({ sessionReady: async () => true }) })).toMatchObject({ sent: 1 });
    expect(await statusOf(promo)).toBe("sent");
  });

  it("stops promos until the next day after a second pause on the same Jakarta day; receipts keep going (PM CRM)", async () => {
    const ready = guard({ sessionReady: async () => true });
    const sender = new Scripted();
    sender.mode = "down";
    await queue("marketing");
    await dispatchDueMessages(crm, sender, at(1), 100, { whatsAppGuard: ready });
    expect(await senderRow()).toMatchObject({ paused_reason: "session_down", pauses_today: 1 });
    sender.mode = "ok";
    expect(await dispatchDueMessages(crm, sender, at(62), 100, { whatsAppGuard: ready })).toMatchObject({ sent: 1 });
    // The second trouble of the day: stopped until midnight in Jakarta, 17.00 UTC.
    sender.mode = "down";
    const later = await queue("marketing");
    await dispatchDueMessages(crm, sender, at(70), 100, { whatsAppGuard: ready });
    const stopped = await senderRow();
    expect(stopped).toMatchObject({ paused_reason: "repeated", pauses_today: 2 });
    expect(stopped.paused_until).toEqual(new Date("2026-10-21T17:00:00Z"));
    const env = { NODE_ENV: "production", CRM_WHATSAPP_PROVIDER: "openwa", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: key };
    expect(await promoGate(crm, at(200), "Asia/Jakarta", env)).toMatchObject({ paused: true, stoppedForDay: true });

    // A receipt still goes, and a failure later that day does not move the stop.
    sender.mode = "ok";
    const receipt = await queue("transactional");
    expect(await dispatchDueMessages(crm, sender, at(200), 100, { whatsAppGuard: ready })).toMatchObject({ sent: 1 });
    expect(await statusOf(receipt)).toBe("sent");
    expect(await statusOf(later)).toBe("queued");
    sender.mode = "down";
    await queue("transactional");
    await dispatchDueMessages(crm, sender, at(210), 100, { whatsAppGuard: ready });
    expect(await senderRow()).toMatchObject({ paused_reason: "repeated", paused_until: new Date("2026-10-21T17:00:00Z") });

    // Next morning, connected: promos start again, and a new day's first trouble is an ordinary pause.
    sender.mode = "ok";
    const morning = new Date("2026-10-22T02:30:00Z");
    // The promo, and the receipt that failed last night, retried.
    expect(await dispatchDueMessages(crm, sender, morning, 100, { whatsAppGuard: ready })).toMatchObject({ sent: 2 });
    expect(await statusOf(later)).toBe("sent");
    sender.mode = "down";
    await queue("transactional");
    await dispatchDueMessages(crm, sender, new Date(morning.getTime() + 5 * 60_000), 100, { whatsAppGuard: ready });
    expect(await senderRow()).toMatchObject({ paused_reason: "session_down", pauses_today: 1, paused_until: new Date(morning.getTime() + 65 * 60_000) });
  });

  it("tells Studio the day is used up and sending starts again tomorrow at 09.00", async () => {
    await queue("marketing");
    await dispatchDueMessages(crm, new Scripted(), at(1), 100, { whatsAppGuard: guard() });
    await db.updateTable("crm_whatsapp_senders").set({ promo_count: 30 }).where("sender_key", "=", key).execute();
    const env = { NODE_ENV: "production", CRM_WHATSAPP_PROVIDER: "openwa", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: key };
    expect(await promoGate(crm, at(5), "Asia/Jakarta", env)).toEqual({ paused: false, stoppedForDay: false, capped: true, inHours: true, resumeTomorrow: true, resumeAt: "09.00" });
    expect(await promoGate(crm, at(5), "Asia/Jakarta", { NODE_ENV: "development" })).toBeNull();
  });

  it("tells Studio the branch's hours, not Jakarta's (Hermes on #576)", async () => {
    const env = { NODE_ENV: "production", CRM_WHATSAPP_PROVIDER: "openwa", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: key };
    const morning = new Date("2026-10-21T01:15:00Z"); // 08.15 WIB, 09.15 WITA
    const evening = new Date("2026-10-21T12:15:00Z"); // 19.15 WIB, 20.15 WITA
    expect(await promoGate(crm, morning, ["Asia/Makassar"], env)).toMatchObject({ inHours: true });
    expect(await promoGate(crm, morning, ["Asia/Jakarta"], env)).toMatchObject({ inHours: false, resumeTomorrow: false, resumeAt: "09.00" });
    // A merchant with branches in both: promos are going out for one of them.
    expect(await promoGate(crm, morning, ["Asia/Jakarta", "Asia/Makassar"], env)).toMatchObject({ inHours: true });
    expect(await promoGate(crm, evening, ["Asia/Makassar"], env)).toMatchObject({ inHours: false, resumeTomorrow: true });
    expect(await promoGate(crm, evening, ["Asia/Jakarta", "Asia/Makassar"], env)).toMatchObject({ inHours: true });
    // No branch known: Jakarta, as before.
    expect(await promoGate(crm, morning, [], env)).toMatchObject({ inHours: false });
  });

  it("reads the merchant's branch zones for that status", async () => {
    const { merchantTimeZones } = await import("@/server/crm-bridge");
    await db.updateTable("stores").set({ timezone: "Asia/Makassar" }).where("id", "=", menu.storeIds[1]).execute();
    expect([...(await merchantTimeZones(db, menu.merchantId))].sort()).toEqual(["Asia/Jakarta", "Asia/Makassar"]);
  });

  it("is on whenever WhatsApp is live and off for the development fake", () => {
    expect(liveWhatsAppGuard({ NODE_ENV: "development" })).toBeNull();
    const live = liveWhatsAppGuard({ NODE_ENV: "production", CRM_WHATSAPP_PROVIDER: "openwa", OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "k".repeat(32), OPENWA_SESSION_ID: "servana" });
    expect(live).toMatchObject({ senderKey: "servana", config: waGuardConfig({}) });
  });
});
