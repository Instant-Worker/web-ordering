import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSummary } from "@/lib/owner-summary/content";
import { FakeMessageSender } from "@/server/crm/sender";
import type { DB } from "@/server/db/types";
import { isoWeekday } from "@/lib/owner-summary/schedule";
import { loadSummaryFacts, merchantClock } from "@/server/owner-summary/facts";
import { mayUseSummary, summaryActor, summaryAllowed } from "@/server/owner-summary/access";
import { connectionNote, sampleBlockedReason, summaryPreview, whatsAppConnection } from "@/server/owner-summary/preview";
import { ACTIVATION_KEYWORD, activationLink, isLocked, ownNumberGuidance } from "@/server/owner-summary/activation";
import { dispatchOwnerSummaryMessages, listOutbox, queueSample, runOwnerSummaries } from "@/server/owner-summary/job";
import {
  addRecipient,
  answerConsent,
  findConsent,
  listRecipients,
  removeRecipient,
  resendConsent,
  saveSetting,
  MAX_RESENDS,
  recipientRights,
  resendState,
  SummaryError,
  type SummaryActor,
} from "@/server/owner-summary/settings";
import { NOT_AT_TILL, NOT_COUNTED, REACHED_TILL, salesReport } from "@/server/reports/sales";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const DAY = "2026-10-15"; // a Thursday
const LAST_WEEK = "2026-10-08";
/** 22:05 WIB on DAY: five minutes after the default send time. */
const AT_SEND = new Date("2026-10-15T15:05:00Z");
const ENV = { NODE_ENV: "test", STUDIO_BASE_URL: "https://studio.servana.test" };
/** The owner or a role with staff.manage, and someone with report.read only (#247). */
const manager = (membershipId: string | null): SummaryActor => ({ membershipId, canManageAll: true });
const reader = (membershipId: string): SummaryActor => ({ membershipId, canManageAll: false });

/**
 * Nostro on a Thursday at three stores: Tebet steady, RSPI Bintaro down a third, Kemang marked closed,
 * a voided croissant, a cancelled order, one flagged shift whose cashier is named Rina, a sold-out
 * dish and a low ingredient. A second merchant has bigger sales the summary must never count.
 */
describe.skipIf(!testDatabaseUrl)("daily summary against PostgreSQL", () => {
  let db: Kysely<DB>;
  const a = { merchant: "", tebet: "", rspi: "", kemang: "", owner: "", cashier: "", kopi: "", croissant: "" };
  const b = { merchant: "", store: "", kopi: "" };
  let seq = 0;

  const one = async <T,>(query: ReturnType<typeof sql<T>>) => (await query.execute(db)).rows[0];

  async function order(merchant: string, store: string, date: string, subtotal: number, status = "completed", paymentStatus?: string, tableSession?: string) {
    seq++;
    return (
      await one(sql<{ id: string }>`
        INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status, subtotal, grand_total, table_session_id)
        VALUES (${merchant}, ${store}, 'dine_in', ${date}::date, ${`N-${seq}`}, ${`${date}T05:00:00Z`}::timestamptz, ${status},
                ${paymentStatus ?? (status === "cancelled" ? "unpaid" : "paid")}, ${subtotal}, ${subtotal}, ${tableSession ?? null})
        RETURNING id`)
    ).id;
  }

  async function item(orderId: string, dish: string, name: string, price: number, voided = false) {
    await sql`
      INSERT INTO order_items (order_id, depth, dish_id, name_snapshot, unit_price, qty, line_total, voided_at, voided_by, void_reason)
      VALUES (${orderId}, 0, ${dish}, ${name}, ${price}, 1, ${price}, ${voided ? sql`now()` : null}, ${voided ? a.cashier : null}, ${voided ? "Salah input" : null})`.execute(db);
  }

  async function member(merchant: string, name: string) {
    const user = await one(sql<{ id: string }>`INSERT INTO users (email, full_name) VALUES (${`${name.toLowerCase()}-${merchant.slice(0, 6)}@nostro.test`}, ${name}) RETURNING id`);
    const role = await one(sql<{ id: string }>`INSERT INTO roles (merchant_id, name) VALUES (${merchant}, ${`Peran ${name}`}) RETURNING id`);
    return (await one(sql<{ id: string }>`INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES (${user.id}, ${merchant}, ${role.id}, 'active') RETURNING id`)).id;
  }

  beforeAll(async () => {
    db = await freshDatabase();
    const merchant = async (name: string, slug: string) => {
      const id = (await one(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES (${name}, ${slug}) RETURNING id`)).id;
      await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${id})`.execute(db);
      return id;
    };
    const store = async (merchantId: string, code: string, name: string, at: string) =>
      (await one(sql<{ id: string }>`INSERT INTO stores (merchant_id, code, name, created_at) VALUES (${merchantId}, ${code}, ${name}, ${at}::timestamptz) RETURNING id`)).id;
    const dish = async (merchantId: string, name: string, price: number, trackStock = false) =>
      (await one(sql<{ id: string }>`INSERT INTO dishes (merchant_id, name, base_price, track_stock) VALUES (${merchantId}, ${name}, ${price}, ${trackStock}) RETURNING id`)).id;

    a.merchant = await merchant("Nostro Cafe", "nostro-test");
    a.tebet = await store(a.merchant, "TBT", "Nostro Tebet", "2026-01-01T00:00:00Z");
    a.rspi = await store(a.merchant, "RSPI", "RSPI Bintaro", "2026-02-01T00:00:00Z");
    a.kemang = await store(a.merchant, "KMG", "Nostro Kemang", "2026-03-01T00:00:00Z");
    a.owner = await member(a.merchant, "Jamal");
    a.cashier = await member(a.merchant, "Rina");
    a.kopi = await dish(a.merchant, "Es Kopi Susu", 28000);
    a.croissant = await dish(a.merchant, "Almond Croissant", 32000, true);

    b.merchant = await merchant("Kopi Lain", "kopi-lain");
    b.store = await store(b.merchant, "KMG", "Kopi Lain Kemang", "2026-01-01T00:00:00Z");
    b.kopi = await dish(b.merchant, "Es Kopi Susu", 30000);

    // Last Thursday: Tebet 1.0 jt, RSPI 0.9 jt.
    for (let i = 0; i < 10; i++) await item(await order(a.merchant, a.tebet, LAST_WEEK, 100_000), a.kopi, "Es Kopi Susu", 100_000);
    for (let i = 0; i < 9; i++) await item(await order(a.merchant, a.rspi, LAST_WEEK, 100_000), a.kopi, "Es Kopi Susu", 100_000);
    // This Thursday: Tebet 1.05 jt (+5%), RSPI 0.6 jt (-33%), Kemang closed.
    for (let i = 0; i < 7; i++) await item(await order(a.merchant, a.tebet, DAY, 150_000), a.kopi, "Es Kopi Susu", 150_000);
    for (let i = 0; i < 6; i++) await item(await order(a.merchant, a.rspi, DAY, 100_000), a.kopi, "Es Kopi Susu", 100_000);
    const withVoid = await order(a.merchant, a.tebet, DAY, 28_000);
    await item(withVoid, a.kopi, "Es Kopi Susu", 28_000);
    await item(withVoid, a.croissant, "Almond Croissant", 32_000, true);
    await order(a.merchant, a.rspi, DAY, 56_000, "cancelled");
    await sql`INSERT INTO store_closures (store_id, closed_on, reason) VALUES (${a.kemang}, ${DAY}::date, 'Renovasi')`.execute(db);
    // The other merchant sells much more and has its own closure; none of it may show.
    for (let i = 0; i < 5; i++) await item(await order(b.merchant, b.store, DAY, 900_000), b.kopi, "Es Kopi Susu", 900_000);

    // A closed shift at Tebet, already scored and flagged; its cashier is Rina.
    const shift = await one(sql<{ id: string }>`
      INSERT INTO cashier_shifts (store_id, opened_by, closed_by, status, opened_at, closed_at, business_date, expected_cash, counted_cash)
      VALUES (${a.tebet}, ${a.cashier}, ${a.cashier}, 'closed', '2026-10-15T08:00:00Z', '2026-10-15T15:00:00Z', ${DAY}::date, 500000, 300000)
      RETURNING id`);
    await sql`
      INSERT INTO shift_anomalies (shift_id, merchant_id, store_id, cashier_id, business_date, closed_at, metrics, reasons, score, flagged, rules_version)
      VALUES (${shift.id}, ${a.merchant}, ${a.tebet}, ${a.cashier}, ${DAY}::date, '2026-10-15T15:00:00Z', '{}'::jsonb,
              ${JSON.stringify([{ signal: "cash_difference", short: "selisih kas Rp200.000", text: "Selisih kas Rp200.000." }])}::jsonb, 40, true, 2)`.execute(db);
    // Low ingredient at RSPI.
    const milk = await one(sql<{ id: string }>`
      INSERT INTO ingredients (merchant_id, name, unit, pack_qty_milli, pack_cost, low_stock_milli) VALUES (${a.merchant}, 'Susu UHT', 'ml', 1000000, 20000, 2000000) RETURNING id`);
    await sql`INSERT INTO ingredient_stock (merchant_id, store_id, ingredient_id, qty_on_hand_milli) VALUES (${a.merchant}, ${a.rspi}, ${milk.id}, 500000)`.execute(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("reads the same figures as Laporan, for this merchant only, and never a cashier's name", async () => {
    const facts = await loadSummaryFacts(db, a.merchant, DAY, ENV.STUDIO_BASE_URL);
    const report = await salesReport(db, { merchantId: a.merchant, storeIds: null }, { storeId: null, from: DAY, to: DAY, channel: null });
    expect(facts.totals.net).toBe(report.summary.net);
    expect(facts.totals).toEqual({ orders: 14, net: 1_678_000, lastWeekOrders: 19, lastWeekNet: 1_900_000, unpaidOrders: 0 });
    expect(facts.stores.map((s) => [s.name, s.closed, s.net, s.lastWeekNet])).toEqual([
      ["Nostro Kemang", true, 0, 0],
      ["Nostro Tebet", false, 1_078_000, 1_000_000],
      ["RSPI Bintaro", false, 600_000, 900_000],
    ]);
    expect(facts.cancelledOrders).toBe(1);
    expect(facts).toMatchObject({ voidedItems: 1, voidedValue: 32_000 });
    // The cashier is "Kasir N" as on the Shift kasir page, never a name.
    expect(facts.flaggedShifts).toEqual([{ storeName: "Nostro Tebet", openedAt: "15.00", cashier: expect.stringMatching(/^Kasir \d+$/) }]);
    expect(facts.soldOut).toEqual([
      { dish: "Almond Croissant", store: "Nostro Kemang" },
      { dish: "Almond Croissant", store: "Nostro Tebet" },
      { dish: "Almond Croissant", store: "RSPI Bintaro" },
    ]);
    expect(facts.lowIngredients).toEqual([{ ingredient: "Susu UHT", store: "RSPI Bintaro" }]);

    const body = buildSummary(facts).body;
    expect(body).toContain("Penjualan bersih *Rp1,7 jt* dari 14 pesanan, turun 12% dari Kamis lalu.");
    expect(body).toContain("RSPI Bintaro turun 33%; Nostro Kemang tutup hari ini.");
    expect(body).toContain("1 shift perlu dilihat: Nostro Tebet 15.00.");
    expect(body).not.toMatch(/Rina|Kopi Lain/);
    // Every link opens a Studio page of this merchant, which asks for a login.
    for (const link of body.match(/https?:\/\/\S+/g) ?? []) expect(link).toMatch(/^https:\/\/studio\.servana\.test\/admin\/m\/nostro-test(\/|$)/);
  });

  // Review 5572836877 of #398: a store whose only orders are on an open table bill was working; the
  // summary says they are unpaid instead of "perlu dicek (kasir atau internet)", and the money stays SOLD.
  it("counts a store's orders still on a table bill as unpaid, not as a silent store", async () => {
    const day = "2026-10-01";
    // An order on a table bill needs its open table session (orders_check1).
    const table = await one(sql<{ id: string }>`INSERT INTO dining_tables (store_id, code, qr_token) VALUES (${a.kemang}, 'T1', gen_random_uuid()::text) RETURNING id`);
    const session = await one(sql<{ id: string }>`INSERT INTO table_sessions (store_id, table_id, status) VALUES (${a.kemang}, ${table.id}, 'open') RETURNING id`);
    const bill = await order(a.merchant, a.kemang, day, 80_000, "placed", "on_bill", session.id);
    const counter = await order(a.merchant, a.kemang, day, 40_000, "placed", "pay_at_counter");
    try {
      const facts = await loadSummaryFacts(db, a.merchant, day, ENV.STUDIO_BASE_URL);
      expect(facts.totals).toMatchObject({ orders: 0, net: 0, unpaidOrders: 2 });
      expect(facts.stores.find((s) => s.name === "Nostro Kemang")).toMatchObject({ closed: false, orders: 0, net: 0, unpaidOrders: 2 });
      const body = buildSummary(facts).body;
      expect(body).toContain("Nostro Kemang 2 pesanan belum dibayar");
      expect(body).not.toContain("Nostro Kemang buka tanpa penjualan");
    } finally {
      await sql`DELETE FROM orders WHERE id IN (${bill}, ${counter})`.execute(db);
      await sql`DELETE FROM table_sessions WHERE id = ${session.id}`.execute(db);
      await sql`DELETE FROM dining_tables WHERE id = ${table.id}`.execute(db);
    }
  });

  it("counts the voids of an order Counter cancelled by voiding its last item", async () => {
    // Counter cancels an order once its last item is voided (src/server/counter/orders.ts): the
    // order is cancelled and unpaid, its one item voided.
    const gone = await order(a.merchant, a.tebet, DAY, 56_000, "cancelled");
    await item(gone, a.croissant, "Almond Croissant", 56_000, true);
    // An order still waiting for an online payment never reached the till: its void is not counted.
    const waiting = await order(a.merchant, a.tebet, DAY, 40_000, "pending_payment");
    await item(waiting, a.kopi, "Kopi Susu Gula", 40_000, true);
    const facts = await loadSummaryFacts(db, a.merchant, DAY, ENV.STUDIO_BASE_URL);
    expect(facts).toMatchObject({ cancelledOrders: 2, voidedItems: 2, voidedValue: 32_000 + 56_000 });
    expect(buildSummary(facts).body).toContain("Batal: 2 pesanan dibatalkan, 2 item dibatalkan (Rp88 rb).");
    // The rule comes from the reports' own list, less cancelled: one place to add a new status.
    expect(NOT_AT_TILL).toEqual(NOT_COUNTED.filter((s) => s !== "cancelled"));
    expect(REACHED_TILL.compile(db).sql).toBe("o.status NOT IN ('pending_payment', 'expired')");
    await sql`DELETE FROM orders WHERE id IN (${gone}, ${waiting})`.execute(db);
  });

  it("sets the automatic send time from the stores' own hours, not a channel's", async () => {
    const thursday = isoWeekday(DAY);
    await sql`INSERT INTO store_hours (store_id, day_of_week, open_time, close_time, channel) VALUES (${a.tebet}, ${thursday}, '08:00', '21:00', NULL)`.execute(db);
    expect((await merchantClock(db, a.merchant, null)).offsetFor(DAY)).toBe(21 * 60 + 30);
    // A takeaway-only row that closes later must not move the summary.
    await sql`INSERT INTO store_hours (store_id, day_of_week, open_time, close_time, channel) VALUES (${a.tebet}, ${thursday}, '08:00', '23:00', 'takeaway')`.execute(db);
    expect((await merchantClock(db, a.merchant, null)).offsetFor(DAY)).toBe(21 * 60 + 30);
    await sql`DELETE FROM store_hours WHERE store_id = ${a.tebet}`.execute(db);
  });

  it("refuses a number that is not a phone, and the same number twice", async () => {
    await expect(addRecipient(db, a.merchant, manager(a.owner), { name: "Jamal", phone: "12345" })).rejects.toBeInstanceOf(SummaryError);
    await expect(addRecipient(db, a.merchant, manager(a.owner), { name: " ", phone: "0812-3456-7890" })).rejects.toThrow(/nama/);
    const id = await addRecipient(db, a.merchant, manager(a.owner), { name: "Jamal", phone: "0812-3456-7890" });
    await expect(addRecipient(db, a.merchant, manager(a.owner), { name: "Jamal lagi", phone: "+62 812 3456 7890" })).rejects.toThrow(/sudah ada/);
    const [jamal] = await listRecipients(db, a.merchant);
    expect(jamal).toMatchObject({ id, phone: "+6281234567890", status: "pending" });
    // The other merchant may add the same number for itself.
    await addRecipient(db, b.merchant, manager(null), { name: "Jamal", phone: "081234567890" });
  });

  it("records consent only through the confirmation link, once", async () => {
    const [jamal] = await listRecipients(db, a.merchant);
    const consent = (await listOutbox(db, a.merchant)).find((m) => m.kind === "consent");
    expect(consent?.body).toMatch(/^Halo Jamal, Nostro Cafe ingin mengirim ringkasan penjualan harian ke nomor ini lewat WhatsApp\. Setuju atau tolak di sini: http/);
    // Studio's outbox shows the link masked: the token answers for the recipient, so it lives only in
    // the variables, and only the message that goes out carries it.
    expect(consent!.body).toMatch(/\/admin\/ringkasan-harian\/setuju\/•••$/);
    const row = await db.selectFrom("owner_summary_messages").select(["id", "body", "variables"]).where("id", "=", consent!.id).executeTakeFirstOrThrow();
    const link = (row.variables as Record<string, string>).tautan;
    const token = link.match(/setuju\/([A-Za-z0-9_-]+)$/)![1];
    expect(row.body).not.toContain(token);
    const sender = new FakeMessageSender();
    expect(await dispatchOwnerSummaryMessages(db, sender, new Date(), ENV, { ids: [row.id] })).toMatchObject({ sent: 1 });
    expect(sender.sent[0].body).toBe(`Halo Jamal, Nostro Cafe ingin mengirim ringkasan penjualan harian ke nomor ini lewat WhatsApp. Setuju atau tolak di sini: ${link}`);
    expect(sender.sent[0].variables).toMatchObject({ tautan: link });
    expect(await findConsent(db, token)).toEqual({ merchantName: "Nostro Cafe", recipientName: "Jamal", status: "pending" });
    expect(await answerConsent(db, `${token}x`, true)).toBe(false);
    expect(await answerConsent(db, token, true, new Date(Date.now() + 8 * 86_400_000))).toBe(false); // expired
    expect(await answerConsent(db, token, true)).toBe(true);
    expect(await answerConsent(db, token, false)).toBe(false); // used
    expect(await findConsent(db, token)).toBeNull();
    expect((await listRecipients(db, a.merchant)).find((r) => r.id === jamal.id)?.status).toBe("active");
    await expect(resendConsent(db, a.merchant, manager(a.owner), jamal.id)).rejects.toThrow(/sudah setuju/);
    // Sari is added but never answers, so she gets no summary.
    await addRecipient(db, a.merchant, manager(a.owner), { name: "Sari", phone: "0813-1111-2222" });
  });

  it("puts nothing in the outbox while the summary is off", async () => {
    await db.deleteFrom("owner_summary_messages").execute();
    await saveSetting(db, a.merchant, manager(a.owner), { enabled: false, sendTime: null });
    const report = await runOwnerSummaries(db, new FakeMessageSender(), AT_SEND, ENV);
    expect(report.built).toBe(0);
    expect(await db.selectFrom("owner_summaries").select("id").execute()).toHaveLength(0);
    expect(await db.selectFrom("owner_summary_messages").select("id").execute()).toHaveLength(0);
  });

  it("waits for the send time, then builds and sends once however many ticks run", async () => {
    await saveSetting(db, a.merchant, manager(a.owner), { enabled: true, sendTime: null });
    const sender = new FakeMessageSender();
    expect((await runOwnerSummaries(db, sender, new Date("2026-10-15T14:55:00Z"), ENV)).built).toBe(0);
    const ticks = await Promise.all([1, 2, 3].map(() => runOwnerSummaries(db, sender, AT_SEND, ENV)));
    expect(ticks.reduce((n, t) => n + t.built, 0)).toBe(1);
    await runOwnerSummaries(db, sender, new Date(AT_SEND.getTime() + 60_000), ENV);
    const summaries = await db.selectFrom("owner_summaries").select(["merchant_id", "body"]).execute();
    expect(summaries).toHaveLength(1);
    const messages = await db.selectFrom("owner_summary_messages").selectAll().where("kind", "=", "summary").execute();
    // Jamal agreed; Sari did not.
    expect(messages.map((m) => [m.to_phone, m.status, m.sent_mode])).toEqual([["+6281234567890", "sent", "fake"]]);
    expect(messages[0].body).toBe(summaries[0].body);
    expect(sender.sent.filter((m) => m.id === messages[0].id)).toHaveLength(1);
    expect(sender.sent[0].variables).toMatchObject({ judul: "Nostro Cafe · Kamis 15 Okt" });
  });

  it("retries a refused send on the same row, and never twice once sent", async () => {
    const [jamal] = await listRecipients(db, a.merchant);
    const content = buildSummary(await loadSummaryFacts(db, a.merchant, DAY, ENV.STUDIO_BASE_URL));
    const first = await queueSample(db, a.merchant, jamal.id, content, "nonce-aaaaaaaaaaaa", AT_SEND);
    expect(await queueSample(db, a.merchant, jamal.id, content, "nonce-aaaaaaaaaaaa", AT_SEND)).toBeNull();
    const sender = new FakeMessageSender();
    sender.failNext = 1;
    expect(await dispatchOwnerSummaryMessages(db, sender, AT_SEND, ENV, { ids: [first!] })).toEqual({ sent: 0, failed: 0, waiting: 0 });
    const later = new Date(AT_SEND.getTime() + 10 * 60_000);
    expect(await dispatchOwnerSummaryMessages(db, sender, later, ENV, { ids: [first!] })).toEqual({ sent: 1, failed: 0, waiting: 0 });
    expect(await dispatchOwnerSummaryMessages(db, sender, new Date(later.getTime() + 3_600_000), ENV)).toEqual({ sent: 0, failed: 0, waiting: 0 });
    const row = await db.selectFrom("owner_summary_messages").selectAll().where("id", "=", first!).executeTakeFirstOrThrow();
    expect([row.status, row.attempts]).toEqual(["sent", 2]);
    expect(sender.sent.filter((m) => m.id === first)).toHaveLength(1);
    // Sari has not agreed, so no sample can go to her.
    const sari = (await listRecipients(db, a.merchant)).find((r) => r.name === "Sari")!;
    expect(await queueSample(db, a.merchant, sari.id, content, "nonce-bbbbbbbbbbbb", AT_SEND)).toBeNull();
  });

  it("sends a summary with no approved template, and stays queued with no sender at all", async () => {
    // OpenWA sends the rendered text, so there is no template to wait for (ADR-073 as amended).
    const [jamal] = await listRecipients(db, a.merchant);
    const content = buildSummary(await loadSummaryFacts(db, a.merchant, DAY, ENV.STUDIO_BASE_URL));
    const id = await queueSample(db, a.merchant, jamal.id, content, "nonce-cccccccccccc", AT_SEND);
    const live = { ...ENV, OPENWA_BASE_URL: "https://wa.test", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "s" };
    const sender = new FakeMessageSender();
    expect(await dispatchOwnerSummaryMessages(db, sender, AT_SEND, live, { ids: [id!] })).toEqual({ sent: 1, failed: 0, waiting: 0 });
    const row = await db.selectFrom("owner_summary_messages").selectAll().where("id", "=", id!).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "sent" });
    expect(sender.sent).toHaveLength(1);
    // Without any WhatsApp sender (production without credentials) it simply stays queued.
    expect(await dispatchOwnerSummaryMessages(db, null, AT_SEND, ENV)).toEqual({ sent: 0, failed: 0, waiting: 0 });
  });

  it("drops a removed recipient's queued messages", async () => {
    const sari = (await listRecipients(db, a.merchant)).find((r) => r.name === "Sari")!;
    await resendConsent(db, a.merchant, manager(a.owner), sari.id, new Date(Date.now() + 25 * 3_600_000));
    await removeRecipient(db, a.merchant, manager(a.owner), sari.id);
    const queued = await db.selectFrom("owner_summary_messages").select("id").where("recipient_id", "=", sari.id).where("status", "=", "queued").execute();
    expect(queued).toHaveLength(0);
    await expect(removeRecipient(db, b.merchant, manager(null), sari.id)).rejects.toThrow(/tidak ditemukan/);
  });

  it("previews exactly the message the job stored, and tells whether WhatsApp is really connected", async () => {
    const preview = await summaryPreview(db, a.merchant, new Date("2026-10-15T16:00:00Z"), ENV);
    const stored = await db.selectFrom("owner_summaries").select("body").where("merchant_id", "=", a.merchant).executeTakeFirstOrThrow();
    expect(preview.date).toBe(DAY);
    expect(preview.builtAt).not.toBeNull();
    expect(preview.content.body).toBe(stored.body);
    expect(whatsAppConnection({ NODE_ENV: "test" })).toMatchObject({ mode: "fake", connected: false });
    expect(whatsAppConnection({ NODE_ENV: "production" })).toMatchObject({ mode: "off", connected: false });
    // OpenWA live is connected on its three settings alone: no approved template is involved.
    const openwa = { NODE_ENV: "production", OPENWA_BASE_URL: "https://wa.test", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "s" };
    expect(whatsAppConnection(openwa)).toMatchObject({ mode: "live", summaryTemplateReady: true, consentTemplateReady: true, connected: true });
  });

  it("reports the connection only, because OpenWA needs no approved template", () => {
    const openwa = { NODE_ENV: "production", OPENWA_BASE_URL: "https://wa.test", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "s" };
    const live = whatsAppConnection(openwa);
    expect(sampleBlockedReason(live)).toBeNull();
    expect(connectionNote(live)).toBeNull();
    // Not connected at all: the reason is the connection.
    expect(sampleBlockedReason(whatsAppConnection({ NODE_ENV: "production" }))).toMatch(/WhatsApp belum tersambung/);
  });


  it("opens only for report.read across every store: a store-limited manager gets nothing", async () => {
    const all = new Set(["report.read"]);
    const owner = await member(a.merchant, "Pemilik");
    expect(await mayUseSummary(db, { merchantId: a.merchant, membershipId: owner, permissions: all })).toBe(true);
    const manager = await member(a.merchant, "Manajer");
    await db.insertInto("membership_stores").values({ merchant_id: a.merchant, membership_id: manager, store_id: a.tebet }).execute();
    expect(await mayUseSummary(db, { merchantId: a.merchant, membershipId: manager, permissions: all })).toBe(false);
    expect(await mayUseSummary(db, { merchantId: a.merchant, membershipId: owner, permissions: new Set(["menu.manage"]) })).toBe(false);
    // The Studio nav uses the same rule, so it never shows a link that ends in a 404.
    expect(summaryAllowed({ permissions: all }, null)).toBe(true);
    expect(summaryAllowed({ permissions: all }, new Set([a.tebet]))).toBe(false);
    expect(summaryAllowed({ permissions: new Set(["menu.manage"]) }, null)).toBe(false);
    // A platform admin without a membership is not limited.
    expect(await mayUseSummary(db, { merchantId: a.merchant, membershipId: null, isPlatformAdmin: true, permissions: new Set() })).toBe(true);
  });

  describe("who changes what, and how often a confirmation goes again (#247)", () => {
    const T0 = new Date("2026-10-20T03:00:00Z"); // 10.00 WIB on a Tuesday
    const at = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);
    const c = { merchant: "", owner: "", manager: "", reader: "", budi: "" };
    const readOnly = new Set(["report.read"]);

    async function tokenFor(recipientId: string) {
      const row = await db
        .selectFrom("owner_summary_messages")
        .select("variables")
        .where("recipient_id", "=", recipientId)
        .where("kind", "=", "consent")
        .orderBy("created_at", "desc")
        .executeTakeFirstOrThrow();
      return (row.variables as Record<string, string>).tautan.match(/setuju\/([A-Za-z0-9_-]+)$/)![1];
    }
    const row = async (id: string) => (await listRecipients(db, c.merchant)).find((r) => r.id === id)!;
    /** Hands every queued confirmation for `phone` to the fake WhatsApp sender, so it counts as sent. */
    async function deliver(phone: string, now: Date) {
      const queued = await db
        .selectFrom("owner_summary_messages")
        .select("id")
        .where("merchant_id", "=", c.merchant)
        .where("to_phone", "=", phone)
        .where("kind", "=", "consent")
        .where("status", "=", "queued")
        .execute();
      await dispatchOwnerSummaryMessages(db, new FakeMessageSender(), now, ENV, { ids: queued.map((m) => m.id) });
    }

    beforeAll(async () => {
      c.merchant = (await one(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES ('Kopi Tiga', 'kopi-tiga') RETURNING id`)).id;
      const user = await one(sql<{ id: string }>`INSERT INTO users (email, full_name) VALUES ('owner@kopi-tiga.test', 'Jamal') RETURNING id`);
      const role = await one(sql<{ id: string }>`INSERT INTO roles (merchant_id, name, is_system) VALUES (${c.merchant}, 'Owner', true) RETURNING id`);
      c.owner = (await one(sql<{ id: string }>`INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES (${user.id}, ${c.merchant}, ${role.id}, 'active') RETURNING id`)).id;
      c.manager = await member(c.merchant, "Manajer");
      c.reader = await member(c.merchant, "Akuntan");
      c.budi = await member(c.merchant, "Budi");
    });

    it("QA-153-09/11: report.read only views; the owner's number is removed only by that owner", async () => {
      // The page's actor: the system Owner role, or staff.manage; report.read alone changes nothing else.
      expect(await summaryActor(db, { merchantId: c.merchant, membershipId: c.owner, permissions: readOnly })).toEqual(manager(c.owner));
      expect(await summaryActor(db, { merchantId: c.merchant, membershipId: c.manager, permissions: new Set(["report.read", "staff.manage"]) })).toEqual(
        manager(c.manager),
      );
      expect(await summaryActor(db, { merchantId: c.merchant, membershipId: c.reader, permissions: readOnly })).toEqual(reader(c.reader));

      await expect(saveSetting(db, c.merchant, reader(c.reader), { enabled: true, sendTime: "22:00" }, T0)).rejects.toThrow(/Hanya owner/);
      await expect(addRecipient(db, c.merchant, reader(c.reader), { name: "Teman", phone: "0812-0000-0001" }, T0)).rejects.toThrow(/Hanya owner/);
      expect(await listRecipients(db, c.merchant)).toHaveLength(0);
      expect(await db.selectFrom("owner_summary_settings").select("merchant_id").where("merchant_id", "=", c.merchant).execute()).toHaveLength(0);

      const own = await addRecipient(db, c.merchant, manager(c.owner), { name: "Jamal", phone: "0812-0000-0010", self: true }, T0);
      const sari = await addRecipient(db, c.merchant, manager(c.manager), { name: "Sari", phone: "0812-0000-0011" }, T0);
      expect(await row(own)).toMatchObject({ membershipId: c.owner, ownerNumber: true });
      expect(await row(sari)).toMatchObject({ membershipId: null, ownerNumber: false });

      await expect(removeRecipient(db, c.merchant, reader(c.reader), sari, T0)).rejects.toThrow(/nomor Anda sendiri/);
      await expect(resendConsent(db, c.merchant, reader(c.reader), sari, at(30))).rejects.toThrow(/nomor Anda sendiri/);
      await expect(removeRecipient(db, c.merchant, reader(c.reader), own, T0)).rejects.toThrow(/owner itu sendiri/);
      // staff.manage is not enough for the owner's number.
      expect(recipientRights(manager(c.manager), await row(own)).remove).toBe(false);
      await expect(removeRecipient(db, c.merchant, manager(c.manager), own, T0)).rejects.toThrow(/owner itu sendiri/);
      expect(recipientRights(manager(c.owner), await row(own)).remove).toBe(true);

      await saveSetting(db, c.merchant, manager(c.manager), { enabled: true, sendTime: "22:00" }, T0);
      await removeRecipient(db, c.merchant, manager(c.manager), sari, T0);
      await removeRecipient(db, c.merchant, manager(c.owner), own, T0);
      expect(await listRecipients(db, c.merchant)).toHaveLength(0);
    });

    it("QA-153-10: staff with report.read stop and join again for their own number only", async () => {
      const mine = await addRecipient(db, c.merchant, reader(c.reader), { name: "Akuntan", phone: "0812-0000-0020", self: true }, T0);
      expect(await row(mine)).toMatchObject({ membershipId: c.reader, status: "pending" });
      expect(recipientRights(reader(c.reader), await row(mine))).toEqual({ remove: true, resend: true });
      await expect(addRecipient(db, c.merchant, reader(c.reader), { name: "Akuntan", phone: "0812-0000-0021", self: true }, T0)).rejects.toThrow(/Nomor Anda sudah ada/);
      // A number in the list is not theirs to take over, so not theirs to remove.
      const sari = await addRecipient(db, c.merchant, manager(c.manager), { name: "Sari", phone: "0812-0000-0022" }, T0);
      await expect(addRecipient(db, c.merchant, reader(c.budi), { name: "Budi", phone: "0812-0000-0022", self: true }, T0)).rejects.toThrow(/sudah ada/);
      expect((await row(sari)).membershipId).toBeNull();
      // A manager may mark a number they added as their own.
      expect(await addRecipient(db, c.merchant, manager(c.manager), { name: "Manajer", phone: "0812-0000-0022", self: true }, T0)).toBe(sari);
      expect((await row(sari)).membershipId).toBe(c.manager);

      await removeRecipient(db, c.merchant, reader(c.reader), mine, at(1));
      const again = await addRecipient(db, c.merchant, reader(c.reader), { name: "Akuntan", phone: "0812-0000-0020", self: true }, at(25));
      expect(await row(again)).toMatchObject({ membershipId: c.reader, status: "pending" });
      await removeRecipient(db, c.merchant, reader(c.reader), again, at(3));
      await removeRecipient(db, c.merchant, manager(c.manager), sari, at(3));
    });

    it("QA-153-12: nobody else asks someone who declined again; only they sign up again", async () => {
      const budi = await addRecipient(db, c.merchant, manager(c.owner), { name: "Budi", phone: "0812-0000-0030" }, T0);
      expect(await answerConsent(db, await tokenFor(budi), false, at(1))).toBe(true);
      const declined = await row(budi);
      expect(declined.status).toBe("declined");
      expect(recipientRights(manager(c.owner), declined)).toEqual({ remove: true, resend: false });
      await expect(resendConsent(db, c.merchant, manager(c.owner), budi, at(48))).rejects.toThrow(/sudah menolak/);
      const before = await db.selectFrom("owner_summary_messages").select("id").where("recipient_id", "=", budi).execute();
      expect(before).toHaveLength(1);

      // The admin still removes the number, and cannot add it back.
      await removeRecipient(db, c.merchant, manager(c.owner), budi, at(48));
      await expect(addRecipient(db, c.merchant, manager(c.owner), { name: "Budi", phone: "+62 812 0000 0030" }, at(72))).rejects.toThrow(/sudah menolak/);

      // Budi signs up again himself, declines again, and asks again himself.
      const self = await addRecipient(db, c.merchant, reader(c.budi), { name: "Budi", phone: "0812-0000-0030", self: true }, at(72));
      expect(await answerConsent(db, await tokenFor(self), false, at(73))).toBe(true);
      expect(recipientRights(reader(c.budi), await row(self)).resend).toBe(true);
      await resendConsent(db, c.merchant, reader(c.budi), self, at(97));
      expect((await row(self)).status).toBe("pending");
      await removeRecipient(db, c.merchant, reader(c.budi), self, at(98));
    });

    it("#259: report.read sends a sample only to their own number, once it is confirmed", async () => {
      const content = (await summaryPreview(db, a.merchant, AT_SEND, ENV)).content;
      const mine = await addRecipient(db, c.merchant, reader(c.reader), { name: "Akuntan", phone: "0812-0000-0050", self: true }, T0);
      const other = await addRecipient(db, c.merchant, manager(c.owner), { name: "Eka", phone: "0812-0000-0051" }, T0);
      expect(await answerConsent(db, await tokenFor(other), true, at(1))).toBe(true);
      // Pending: not yet.
      expect(await queueSample(db, c.merchant, mine, content, "sample-own-pending-1", at(1), c.reader)).toBeNull();
      expect(await answerConsent(db, await tokenFor(mine), true, at(2))).toBe(true);
      expect(await queueSample(db, c.merchant, mine, content, "sample-own-active-1", at(2), c.reader)).not.toBeNull();
      // Someone else's confirmed number: refused for them, allowed for the owner (no ownNumberOf).
      expect(await queueSample(db, c.merchant, other, content, "sample-other-1234", at(2), c.reader)).toBeNull();
      expect(await queueSample(db, c.merchant, other, content, "sample-other-owner", at(2))).not.toBeNull();
      await removeRecipient(db, c.merchant, reader(c.reader), mine, at(3));
      await removeRecipient(db, c.merchant, manager(c.owner), other, at(3));
    });

    it("review of #251 (C1-C5): a declined number cannot be claimed as someone's own and asked again", async () => {
      const sari = await addRecipient(db, c.merchant, manager(c.owner), { name: "Sari", phone: "0812-0000-0060" }, T0);
      expect(await answerConsent(db, await tokenFor(sari), false, at(1))).toBe(true); // C1: Sari declines
      // C2: the manager types Sari's number into "Nomor saya": refused, the row stays Sari's and declined.
      await expect(addRecipient(db, c.merchant, manager(c.manager), { name: "Manajer", phone: "0812-0000-0060", self: true }, at(30))).rejects.toThrow(/sudah ada/);
      expect(await row(sari)).toMatchObject({ membershipId: null, status: "declined", name: "Sari" });
      // C3-C5: so nobody but Sari may ask again.
      expect(recipientRights(manager(c.manager), await row(sari)).resend).toBe(false);
      await expect(resendConsent(db, c.merchant, manager(c.manager), sari, at(30))).rejects.toThrow(/sudah menolak/);
      expect((await row(sari)).status).toBe("declined");
      await removeRecipient(db, c.merchant, manager(c.owner), sari, at(31));
    });

    it("review of #251 (minor): a claimed number takes the name of the person who claims it", async () => {
      const added = await addRecipient(db, c.merchant, manager(c.owner), { name: "Nomor kantor", phone: "0812-0000-0061" }, T0);
      expect(await addRecipient(db, c.merchant, manager(c.manager), { name: "Manajer", phone: "0812-0000-0061", self: true }, at(1))).toBe(added);
      expect(await row(added)).toMatchObject({ membershipId: c.manager, name: "Manajer" });
      await removeRecipient(db, c.merchant, manager(c.manager), added, at(2));
    });

    it("review of #251 (B): removing and re-adding one's own number resets neither the 24 hours nor the three", async () => {
      const phone = "0812-0000-0062";
      const outcomes: string[] = [];
      // Six rounds, 25 hours apart: add own number, then remove it.
      for (let round = 0; round < 6; round++) {
        try {
          const id = await addRecipient(db, c.merchant, reader(c.reader), { name: "Akuntan", phone, self: true }, at(round * 25));
          outcomes.push("sent");
          await deliver("+6281200000062", at(round * 25));
          await removeRecipient(db, c.merchant, reader(c.reader), id, at(round * 25 + 1));
        } catch (error) {
          outcomes.push(String((error as Error).message));
        }
      }
      // One first confirmation and three more, then refused.
      expect(outcomes.slice(0, 4)).toEqual(["sent", "sent", "sent", "sent"]);
      expect(outcomes[4]).toMatch(/kali/);
      expect(outcomes[5]).toMatch(/kali/);
      const consents = await db.selectFrom("owner_summary_messages").select("id").where("merchant_id", "=", c.merchant).where("to_phone", "=", "+6281200000062").where("kind", "=", "consent").execute();
      expect(consents).toHaveLength(4);
      // Within the hour: refused on the 24 hours, for one's own number too.
      const other = "0812-0000-0063";
      const id = await addRecipient(db, c.merchant, reader(c.budi), { name: "Budi", phone: other, self: true }, T0);
      await deliver("+6281200000063", T0);
      await removeRecipient(db, c.merchant, reader(c.budi), id, at(1));
      await expect(addRecipient(db, c.merchant, reader(c.budi), { name: "Budi", phone: other, self: true }, at(2))).rejects.toThrow(/baru dikirimi konfirmasi/);
    });

    it("second review of #251: confirmations that never went out use up neither limit", async () => {
      // Four rounds of add, then remove before the dispatcher took anything: every row ends failed.
      const phone = "0812-0000-0064";
      for (let round = 0; round < 4; round++) {
        const id = await addRecipient(db, c.merchant, manager(c.owner), { name: "Rina", phone }, at(round * 25));
        await removeRecipient(db, c.merchant, manager(c.owner), id, at(round * 25 + 1));
      }
      const rows = await db.selectFrom("owner_summary_messages").select(["status", "sent_at"]).where("merchant_id", "=", c.merchant).where("to_phone", "=", "+6281200000064").execute();
      expect(rows).toHaveLength(4);
      expect(rows.every((m) => m.status === "failed" && m.sent_at === null)).toBe(true);
      // The number can still be added, by the owner and an hour after the last removal: nothing was sent.
      // Its new confirmation has not gone out either, so it starts no 24 hours (third review of #251).
      const back = await addRecipient(db, c.merchant, manager(c.owner), { name: "Rina", phone }, at(77));
      expect((await row(back)).resend).toEqual({ left: 3, availableAt: new Date(0) });
      await removeRecipient(db, c.merchant, manager(c.owner), back, at(78));
    });

    it("second review of #251: answering restarts the 24 hours as well as the count", async () => {
      const phone = "0812-0000-0065";
      const mine = await addRecipient(db, c.merchant, reader(c.budi), { name: "Budi", phone, self: true }, T0);
      await deliver("+6281200000065", T0);
      expect(await answerConsent(db, await tokenFor(mine), true, at(1))).toBe(true);
      await removeRecipient(db, c.merchant, reader(c.budi), mine, at(2));
      // Two hours after agreeing and then stopping, he joins again without waiting for the 24 hours.
      const again = await addRecipient(db, c.merchant, reader(c.budi), { name: "Budi", phone, self: true }, at(3));
      expect(await row(again)).toMatchObject({ status: "pending" });
      await removeRecipient(db, c.merchant, reader(c.budi), again, at(4));
    });

    it("PM decision on the lock: the activation link goes to the sender number with the keyword, and only a locked number gets one", async () => {
      expect(ACTIVATION_KEYWORD).toBe("AKTIFKAN RINGKASAN");
      // The text names the merchant by its slug (PM decision of 19 Oct 2026).
      expect(activationLink("nostro", { WHATSAPP_SENDER_NUMBER: "0812-3456-7890" })).toBe("https://wa.me/6281234567890?text=AKTIFKAN%20RINGKASAN%20NOSTRO");
      expect(activationLink("kopi-tiga", { WHATSAPP_SENDER_NUMBER: "+62 812 3456 7890" })).toBe("https://wa.me/6281234567890?text=AKTIFKAN%20RINGKASAN%20KOPI-TIGA");
      // No number, or not a phone number: no link is made up.
      expect(activationLink("nostro", {})).toBeNull();
      expect(activationLink("nostro", { WHATSAPP_SENDER_NUMBER: "nomor kantor" })).toBeNull();
      // Review of #581: the old Qontak number is never the link's target (ADR-065 as amended).
      expect(activationLink("nostro", { QONTAK_WHATSAPP_NUMBER: "0812-3456-7890" })).toBeNull();

      const locked = { left: 0, availableAt: null };
      expect(isLocked({ status: "pending", resend: locked })).toBe(true);
      expect(isLocked({ status: "declined", resend: locked })).toBe(true);
      expect(isLocked({ status: "active", resend: locked })).toBe(false);
      expect(isLocked({ status: "pending", resend: { left: 1, availableAt: at(24) } })).toBe(false);
      // A new number is not locked.
      const fresh = await addRecipient(db, c.merchant, manager(c.owner), { name: "Wati", phone: "0812-0000-0066" }, T0);
      expect(isLocked(await row(fresh))).toBe(false);
      await removeRecipient(db, c.merchant, manager(c.owner), fresh, at(1));
    });

    it("third review of #251: confirmations still queued use up neither limit, and only the newest one waits", async () => {
      // No consent template, so nothing dispatches: one add, then three resends 25 hours apart.
      const phone = "0812-0000-0067";
      const rina = await addRecipient(db, c.merchant, manager(c.owner), { name: "Rina", phone }, T0);
      for (const hours of [25, 50, 75]) await resendConsent(db, c.merchant, manager(c.owner), rina, at(hours));
      // Still askable a month later, with every resend left: nothing reached the phone.
      expect((await row(rina)).resend).toEqual({ left: 3, availableAt: new Date(0) });
      expect(isLocked(await row(rina))).toBe(false);
      await resendConsent(db, c.merchant, manager(c.owner), rina, at(720));
      // Only the newest confirmation waits; the earlier ones were dropped, so a late template sends one link.
      const rows = await db.selectFrom("owner_summary_messages").select(["status", "error"]).where("recipient_id", "=", rina).orderBy("created_at").execute();
      expect(rows.map((m) => m.status)).toEqual(["failed", "failed", "failed", "failed", "queued"]);
      expect(rows[0].error).toBe("Diganti konfirmasi yang lebih baru.");
      await removeRecipient(db, c.merchant, manager(c.owner), rina, at(721));
    });

    it("review of #251: a confirmation still waiting is not sent once the number has declined", async () => {
      const phone = "0812-0000-0068";
      const tari = await addRecipient(db, c.merchant, manager(c.owner), { name: "Tari", phone }, T0);
      await deliver("+6281200000068", T0);
      // A resend waits in the outbox (say the provider timed out and will retry), and Tari says no.
      await resendConsent(db, c.merchant, manager(c.owner), tari, at(25));
      expect(await answerConsent(db, await tokenFor(tari), false, at(26))).toBe(true);
      // The tick runs: nothing goes to Tari.
      const sender = new FakeMessageSender();
      const queued = await db.selectFrom("owner_summary_messages").select("id").where("recipient_id", "=", tari).execute();
      expect(await dispatchOwnerSummaryMessages(db, sender, at(27), ENV, { ids: queued.map((m) => m.id) })).toEqual({ sent: 0, failed: 0, waiting: 0 });
      expect(sender.sent).toHaveLength(0);
      const rows = await db.selectFrom("owner_summary_messages").select(["status", "error"]).where("recipient_id", "=", tari).orderBy("idempotency_key").execute();
      expect(rows).toEqual([
        { status: "sent", error: null },
        { status: "failed", error: "Penerima sudah menjawab sebelum pesan terkirim." },
      ]);
      expect((await row(tari)).status).toBe("declined");
      await removeRecipient(db, c.merchant, manager(c.owner), tari, at(28));
    });

    it("review of #343: a confirmation answered while the provider is sending it stays dropped", async () => {
      const phone = "0812-0000-0069";
      const yogi = await addRecipient(db, c.merchant, manager(c.owner), { name: "Yogi", phone }, T0);
      await deliver("+6281200000069", T0);
      await resendConsent(db, c.merchant, manager(c.owner), yogi, at(25));
      const token = await tokenFor(yogi);
      // The dispatcher has claimed the resend; Yogi declines before the provider answers.
      class SlowSender extends FakeMessageSender {
        override async send(message: Parameters<FakeMessageSender["send"]>[0]) {
          expect(await answerConsent(db, token, false, at(26))).toBe(true);
          return super.send(message);
        }
      }
      const sender = new SlowSender();
      const queued = await db.selectFrom("owner_summary_messages").select("id").where("recipient_id", "=", yogi).where("status", "=", "queued").execute();
      expect(await dispatchOwnerSummaryMessages(db, sender, at(26), ENV, { ids: queued.map((m) => m.id) })).toEqual({ sent: 0, failed: 0, waiting: 0 });
      expect(sender.sent).toHaveLength(1);
      const stored = await db.selectFrom("owner_summary_messages").select(["status", "error", "sent_at", "provider_message_id"]).where("id", "=", queued[0].id).executeTakeFirstOrThrow();
      // Still failed, so it is not counted as a confirmation the number got; the provider's id is kept.
      expect(stored).toMatchObject({ status: "failed", error: "Penerima sudah menjawab sebelum pesan terkirim.", sent_at: null, provider_message_id: `fake-${queued[0].id}` });
      expect((await row(yogi)).status).toBe("declined");
      await removeRecipient(db, c.merchant, manager(c.owner), yogi, at(27));
    });

    it("QA-153-13: one resend per 24 hours and three in all, also on a double click or two tabs", async () => {
      // Each confirmation reaches the provider right away (only accepted ones count, third review of #251).
      const dewi = await addRecipient(db, c.merchant, manager(c.owner), { name: "Dewi", phone: "0812-0000-0040" }, T0);
      await deliver("+6281200000040", T0);
      await expect(resendConsent(db, c.merchant, manager(c.owner), dewi, at(1))).rejects.toThrow("Konfirmasi baru bisa dikirim ulang lagi Rabu, 21 Okt pukul 10.00 WIB.");
      // Two tabs at once: the row lock orders them, and only one confirmation is left to go; the other is
      // dropped as superseded before anything was sent (third review of #251).
      const both = await Promise.allSettled([resendConsent(db, c.merchant, manager(c.owner), dewi, at(25)), resendConsent(db, c.merchant, manager(c.owner), dewi, at(25))]);
      expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(2);
      const waiting = await db.selectFrom("owner_summary_messages").select("status").where("recipient_id", "=", dewi).where("status", "=", "queued").execute();
      expect(waiting).toHaveLength(1);
      await deliver("+6281200000040", at(25));
      // Once that one went out, the 24 hours hold.
      await expect(resendConsent(db, c.merchant, manager(c.owner), dewi, at(26))).rejects.toThrow(/baru bisa dikirim ulang lagi Kamis, 22 Okt pukul 11\.00 WIB/);
      await resendConsent(db, c.merchant, manager(c.owner), dewi, at(50));
      await deliver("+6281200000040", at(50));
      await resendConsent(db, c.merchant, manager(c.owner), dewi, at(75));
      await deliver("+6281200000040", at(75));
      await expect(resendConsent(db, c.merchant, manager(c.owner), dewi, at(200))).rejects.toThrow(`dikirim ulang ${MAX_RESENDS} kali`);
      expect((await row(dewi)).resend).toEqual({ left: 0, availableAt: null });
      // Locked: Studio shows "Terkunci" and no resend goes, the owner's included (ADR-054).
      expect(isLocked(await row(dewi))).toBe(true);
      // Four went out (the first and three resends); the double click's extra one was dropped unsent.
      const sent = await db.selectFrom("owner_summary_messages").select(["idempotency_key", "status"]).where("recipient_id", "=", dewi).orderBy("idempotency_key").execute();
      expect(sent.map((m) => m.status)).toEqual(["sent", "failed", "sent", "sent", "sent"]);
      expect(sent.map((m) => m.idempotency_key)).toEqual([1, 2, 3, 4, 5].map((n) => `consent:${dewi}:${n}`));

      // Removing and adding the number again resets nothing: four confirmations delivered without an answer,
      // and the number gets no more, within the 24 hours or after (the 24 hours alone: the self case above).
      await removeRecipient(db, c.merchant, manager(c.owner), dewi, at(76));
      for (const hours of [80, 100]) {
        await expect(addRecipient(db, c.merchant, manager(c.owner), { name: "Dewi", phone: "0812-0000-0040" }, at(hours))).rejects.toThrow(
          "Nomor ini sudah 4 kali dikirimi konfirmasi tanpa jawaban",
        );
      }

      expect(resendState(1, T0)).toEqual({ left: 3, availableAt: at(24) });
      expect(resendState(4, T0)).toEqual({ left: 0, availableAt: null });
      expect(resendState(0, null)).toEqual({ left: 3, availableAt: new Date(0) });
    });
  });

  it("counts the WhatsApp order conversations of the Jakarta date that wait for staff or failed, and no one else's (ADR-090, part d4)", async () => {
    const channel = (await db.insertInto("whatsapp_channels").values({ session_id: "owner-summary-wa", phone: "+6287897747999", state: "connected" }).returning("id").executeTakeFirstOrThrow()).id;
    const insert = async (merchant: string, store: string, peer: string, state: "active" | "needs_staff", since: string | null, lastInbound = "2026-10-15T03:00:00Z") =>
      (
        await db
          .insertInto("wa_order_conversations")
          .values({
            channel_id: channel,
            peer,
            merchant_id: merchant,
            store_id: store,
            agent_state: state,
            needs_staff_reason: state === "needs_staff" ? "guest" : null,
            needs_staff_since: since ? new Date(since) : null,
            last_inbound_at: new Date(lastInbound),
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const message = (conversation: string, status: string, at: string) =>
      sql`INSERT INTO wa_order_messages (conversation_id, direction, status, run_after, created_at) VALUES (${conversation}, 'in', ${status}, ${at}::timestamptz, ${at}::timestamptz)`.execute(db);
    expect((await loadSummaryFacts(db, a.merchant, DAY, null)).waOrderAttention).toBe(0);
    await insert(a.merchant, a.tebet, "+6281200010001", "needs_staff", "2026-10-15T03:00:00Z"); // 10.00 WIB on the date: counted
    await insert(a.merchant, a.tebet, "+6281200010002", "needs_staff", "2026-10-14T16:59:00Z", "2026-10-14T16:59:00Z"); // last wrote 23.59 WIB the day before: not
    await insert(a.merchant, a.tebet, "+6281200010003", "needs_staff", "2026-10-15T17:00:00Z", "2026-10-15T17:00:00Z"); // last wrote 00.00 WIB the day after: not
    await insert(a.merchant, a.tebet, "+6281200010009", "needs_staff", "2026-10-14T03:00:00Z", "2026-10-15T16:59:00Z"); // asked the day before, wrote again 23.59 WIB on the date: counted
    await insert(a.merchant, a.tebet, "+6281200010004", "active", null); // handed back or never asked: not
    const failed = await insert(a.merchant, a.rspi, "+6281200010005", "active", null);
    await message(failed, "failed", "2026-10-15T04:00:00Z"); // a message that failed on the date: counted
    await message(failed, "failed", "2026-10-15T05:00:00Z"); // twice in one conversation: still one
    const sent = await insert(a.merchant, a.rspi, "+6281200010006", "active", null);
    await message(sent, "sent", "2026-10-15T04:00:00Z");
    await message(sent, "failed", "2026-10-14T04:00:00Z"); // failed another day: not
    const both = await insert(a.merchant, a.rspi, "+6281200010007", "needs_staff", "2026-10-15T06:00:00Z");
    await message(both, "failed", "2026-10-15T06:30:00Z"); // asked for staff and failed: one conversation
    await insert(b.merchant, b.store, "+6281200010008", "needs_staff", "2026-10-15T03:00:00Z"); // another merchant: not
    // The "Saran" count leaves out what "Menunggu staf" already counts (PM, #893): 0001, 0009 and 0007 wait; only 0005 is left.
    const factsA = await loadSummaryFacts(db, a.merchant, DAY, null);
    expect(factsA.waOrderAttention).toBe(1);
    expect(factsA.waOrder?.waiting).toBe(3);
    // No duplicate: waiting (needs_staff and wrote that day) and failed-only conversations are disjoint, 4 conversations in all.
    expect((factsA.waOrderAttention ?? 0) + (factsA.waOrder?.waiting ?? 0)).toBe(4);
    const factsB = await loadSummaryFacts(db, b.merchant, DAY, null);
    expect(factsB.waOrderAttention).toBe(0);
    expect(factsB.waOrder?.waiting).toBe(1);
  });

  it("reads one definition of 'cancelled' and 'waiting' across the Batal line, the WhatsApp lines and the Saran count (ORD2-07 d4)", async () => {
    const DAY3 = "2026-10-23";
    const channel = (await db.insertInto("whatsapp_channels").values({ session_id: "owner-summary-wa-cross", phone: "+6287897747997", state: "connected" }).returning("id").executeTakeFirstOrThrow()).id;
    const wa = async (status: string) => {
      const id = await order(a.merchant, a.tebet, DAY3, 20_000, status);
      await sql`UPDATE orders SET source = 'whatsapp' WHERE id = ${id}`.execute(db);
    };
    await wa("cancelled");
    await wa("cancelled");
    await wa("expired");
    await order(a.merchant, a.tebet, DAY3, 20_000, "cancelled"); // a web order cancelled: in Batal, not in the WhatsApp line
    const conversation = async (peer: string, state: "active" | "needs_staff", failed: boolean) => {
      const at = new Date("2026-10-23T04:00:00Z");
      const id = (
        await db
          .insertInto("wa_order_conversations")
          .values({ channel_id: channel, peer, merchant_id: a.merchant, store_id: a.tebet, agent_state: state, needs_staff_reason: state === "needs_staff" ? "guest" : null, needs_staff_since: state === "needs_staff" ? at : null, last_inbound_at: at })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      if (failed) await sql`INSERT INTO wa_order_messages (conversation_id, direction, status, run_after, created_at) VALUES (${id}, 'in', 'failed', ${at}::timestamptz, ${at}::timestamptz)`.execute(db);
    };
    await conversation("+6281200030001", "needs_staff", false); // waiting
    await conversation("+6281200030002", "needs_staff", true); // waiting and failed: counted once, as waiting
    await conversation("+6281200030003", "active", true); // failed only: the Saran count
    const facts = await loadSummaryFacts(db, a.merchant, DAY3, null, new Date("2026-10-23T15:05:00Z"));
    // Batal counts every cancelled order of the day; the WhatsApp line counts the WhatsApp ones, cancelled and expired.
    expect(facts.cancelledOrders).toBe(3);
    expect(facts.waOrder?.stopped).toBe(3);
    // Waiting and the Saran count split the three conversations, none twice.
    expect(facts.waOrder?.waiting).toBe(2);
    expect(facts.waOrderAttention).toBe(1);
  });

  it("writes the order-by-WhatsApp lines from the day's figures, only for what happened, with no guest name or number (ORD2-07 d4)", async () => {
    const WA_DAY = "2026-10-20"; // a Tuesday no other test sells on
    const QUIET = "2026-10-22";
    const AT = new Date("2026-10-20T15:05:00Z");
    const guest = { name: "Budi Santoso", phone: "+6281299988877" };
    const channel = (await db.insertInto("whatsapp_channels").values({ session_id: "owner-summary-wa-lines", phone: "+6287897747998", state: "connected" }).returning("id").executeTakeFirstOrThrow()).id;
    const waOrder = async (merchant: string, store: string, date: string, total: number, status = "completed", paymentStatus?: string) => {
      const id = await order(merchant, store, date, total, status, paymentStatus);
      await sql`UPDATE orders SET source = 'whatsapp', customer_name = ${guest.name}, customer_phone = ${guest.phone}, customer_phone_origin = 'wa_inbound' WHERE id = ${id}`.execute(db);
      return id;
    };
    const draft = (merchant: string, store: string, peer: string, status: string, lines: unknown[], at: string) =>
      sql`INSERT INTO wa_order_drafts (merchant_id, store_id, peer, order_channel, customer_name, lines, status, expires_at, updated_at)
          VALUES (${merchant}, ${store}, ${peer}, 'takeaway', ${guest.name}, ${JSON.stringify(lines)}::jsonb, ${status}, ${at}::timestamptz + interval '1 hour', ${at}::timestamptz)`.execute(db);
    const waiting = (merchant: string, store: string, peer: string, lastInbound: string) =>
      db
        .insertInto("wa_order_conversations")
        .values({ channel_id: channel, peer, merchant_id: merchant, store_id: store, agent_state: "needs_staff", needs_staff_reason: "guest", needs_staff_since: new Date(lastInbound), last_inbound_at: new Date(lastInbound) })
        .execute();

    // A quiet day: no WhatsApp order, nothing stopped, nobody waiting, quota far from 80 percent. No line at all, never "0 pesanan".
    const quiet = await loadSummaryFacts(db, a.merchant, QUIET, null, new Date("2026-10-22T15:05:00Z"));
    expect(quiet.waOrder).toEqual({ orders: 0, total: 0, stopped: 0, waiting: 0, quota: null });
    const quietBody = buildSummary(quiet);
    expect(quietBody.lines).toHaveLength(6);
    expect(quietBody.body).not.toMatch(/Pesanan WhatsApp masuk|tidak dilanjutkan|Menunggu staf|Kuota pesanan/);

    // Counted: two orders that reached the till (88.000 + 12.500). Not counted: web order, pending payment, another merchant's.
    await waOrder(a.merchant, a.tebet, WA_DAY, 88_000);
    await waOrder(a.merchant, a.rspi, WA_DAY, 12_500, "placed", "unpaid");
    await order(a.merchant, a.tebet, WA_DAY, 999_999);
    await waOrder(a.merchant, a.tebet, WA_DAY, 40_000, "pending_payment", "unpaid");
    await waOrder(b.merchant, b.store, WA_DAY, 700_000);
    // Stopped: a cancelled and an expired WhatsApp order, plus drafts with lines that were cancelled or expired that Jakarta day.
    await waOrder(a.merchant, a.tebet, WA_DAY, 30_000, "cancelled");
    await waOrder(a.merchant, a.tebet, WA_DAY, 30_000, "expired", "unpaid");
    const lines = [{ dishId: a.kopi, quantity: 1 }];
    await draft(a.merchant, a.tebet, "+6281200020001", "cancelled", lines, "2026-10-20T03:00:00Z"); // counted
    await draft(a.merchant, a.rspi, "+6281200020002", "expired", lines, "2026-10-20T16:59:00Z"); // 23.59 WIB: counted
    await draft(a.merchant, a.rspi, "+6281200020003", "expired", lines, "2026-10-20T17:00:00Z"); // 00.00 WIB next day: not
    await draft(a.merchant, a.tebet, "+6281200020004", "cancelled", [], "2026-10-20T03:00:00Z"); // said hello only: not
    await draft(a.merchant, a.tebet, "+6281200020005", "collecting", lines, "2026-10-20T03:00:00Z"); // still open: not
    await draft(b.merchant, b.store, "+6281200020006", "cancelled", lines, "2026-10-20T03:00:00Z"); // another merchant: not
    await waiting(a.merchant, a.tebet, "+6281200020007", "2026-10-20T04:00:00Z");
    await waiting(a.merchant, a.rspi, "+6281200020008", "2026-10-20T05:00:00Z");
    await waiting(a.merchant, a.rspi, "+6281200020009", "2026-10-19T05:00:00Z"); // wrote the day before: not
    await waiting(b.merchant, b.store, "+6281200020010", "2026-10-20T05:00:00Z"); // another merchant: not
    // 80 percent of the cycle: 4.000 of 5.000.
    await sql`INSERT INTO wa_ai_quota (merchant_id, period_start, quota, used) VALUES (${a.merchant}, '2026-10-01', 5000, 4000)`.execute(db);

    const facts = await loadSummaryFacts(db, a.merchant, WA_DAY, ENV.STUDIO_BASE_URL, AT);
    expect(facts.waOrder).toEqual({ orders: 2, total: 100_500, stopped: 4, waiting: 2, quota: { percent: 80, used: 4000, limit: 5000 } });
    const content = buildSummary(facts);
    // Right after the sales line, in the PM's words, whole rupiah with dots.
    expect(content.lines.slice(1, 5)).toEqual([
      "Pesanan WhatsApp masuk: 2 pesanan, Rp100.500.",
      "Dibatalkan atau tidak dilanjutkan: 4.",
      "Menunggu staf: 2 percakapan.",
      "Kuota pesanan AI terpakai 80 persen (4.000 dari 5.000) bulan ini.",
    ]);
    expect(content.lines).toHaveLength(10);
    // Nothing about the guest: not the name, not the number.
    expect(content.body).not.toContain("Budi");
    expect(content.body).not.toContain("81299988877");
    expect(content.body).not.toContain("6281200020");
    // The other merchant sees only its own: one order of 700.000, one stopped draft, one waiting.
    const other = await loadSummaryFacts(db, b.merchant, WA_DAY, null, AT);
    expect(other.waOrder).toEqual({ orders: 1, total: 700_000, stopped: 1, waiting: 1, quota: null });

    // Under 80 percent the quota line goes; the next day (still this month, 80 percent) it is the only line.
    await sql`UPDATE wa_ai_quota SET used = 3999 WHERE merchant_id = ${a.merchant}`.execute(db);
    expect((await loadSummaryFacts(db, a.merchant, WA_DAY, null, AT)).waOrder?.quota).toBeNull();
    await sql`UPDATE wa_ai_quota SET used = 5000 WHERE merchant_id = ${a.merchant}`.execute(db);
    const out = buildSummary(await loadSummaryFacts(db, a.merchant, QUIET, null, new Date("2026-10-22T15:05:00Z")));
    expect(out.lines).toHaveLength(7);
    expect(out.lines[1]).toBe("Kuota pesanan AI terpakai 100 persen (5.000 dari 5.000) bulan ini.");
    // A quota row of an earlier month counts as unused.
    await sql`UPDATE wa_ai_quota SET period_start = '2026-09-01' WHERE merchant_id = ${a.merchant}`.execute(db);
    expect((await loadSummaryFacts(db, a.merchant, QUIET, null, new Date("2026-10-22T15:05:00Z"))).waOrder?.quota).toBeNull();
  });

});

describe("Kirim contoh: what a staff member is told about their own number (review of #344)", () => {
  const waiting = { left: 2, availableAt: null };
  const locked = { left: 0, availableAt: null };

  it("names the action each state really offers", () => {
    // Pending: a confirmation is waiting in their WhatsApp.
    expect(ownNumberGuidance({ status: "pending", resend: waiting }, false)).toBe("Nomor Anda belum setuju. Setujui lewat pesan konfirmasi di WhatsApp Anda dulu.");
    // Declined: nothing is waiting; "Ikut lagi" on this page asks again.
    expect(ownNumberGuidance({ status: "declined", resend: waiting }, false)).toBe('Nomor Anda menolak ringkasan. Tekan "Ikut lagi" untuk meminta konfirmasi baru.');
    // Locked: no message will come, so only the activation link opens it.
    const lockedText = ownNumberGuidance({ status: "pending", resend: locked }, true);
    expect(lockedText).toContain("Nomor Anda terkunci karena belum menjawab 4 undangan.");
    expect(lockedText).toContain('"Bagikan link aktivasi"');
    expect(ownNumberGuidance({ status: "declined", resend: locked }, true)).toBe(lockedText);
    // Before the link can be shown, the page points at no button that is not there.
    expect(ownNumberGuidance({ status: "pending", resend: locked }, false)).toBe("Nomor Anda terkunci karena belum menjawab 4 undangan.");
  });
});
