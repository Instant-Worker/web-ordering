import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { layoutDocument, renderText } from "@/lib/printing/layout";
import type { ShiftReportDocument } from "@/lib/printing/documents";
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice } from "@/server/counter/auth";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { cardDetailsReady } from "@/lib/counter/cash";
import { EDC_TERMINALS_MAX, EdcTerminalError, listEdcTerminals, saveEdcTerminal } from "@/server/payments/edc-terminals";
import { StoreAccessError } from "@/server/stores/access";

/*
 * EDC machines per store (ADR-055, #154): Studio's list, the cashier's pick on a card payment, the
 * refusals, offline replays, and the totals per machine in the shift report and the day close.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const DAY = "2026-09-26";
const NOON = new Date(`${DAY}T12:00:00+07:00`);
const PASSWORD = "kasir-nostro-2026";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

const printed = (doc: ShiftReportDocument) => renderText(layoutDocument(doc, { paperWidthMm: 58, timeZone: "Asia/Jakarta" }), 58);

describe("printed shift report", () => {
  const doc = (edcTerminals?: ShiftReportDocument["shift"]["edcTerminals"]): ShiftReportDocument => ({
    kind: "shift_report",
    merchantName: "Nostro Cafe",
    storeName: "Tebet",
    reprint: false,
    shift: {
      businessDate: DAY, openedBy: { name: "Rina" }, openedAt: `${DAY}T05:00:00Z`, closedAt: null, status: "open",
      openingCash: 0, cashSales: 0, cashIn: 0, cashOut: 0, expectedCash: 0, countedCash: null, cashDifference: null,
      orderCount: 1, cancelledOrderCount: 0, salesTotal: 150_000, discountTotal: 0,
      payments: [{ name: "Kartu debit (EDC)", count: 2, amount: 110_000 }],
      ...(edcTerminals ? { edcTerminals } : {}),
    },
  }) as ShiftReportDocument;

  it("lets the pay sheet take a card without a machine only while the store lists none (review of #208)", () => {
    const card = { reference: "A25000", last4: "", terminalPicked: false };
    expect(cardDetailsReady({ ...card, terminalCount: 0 })).toBe(true);
    expect(cardDetailsReady({ ...card, terminalCount: 2 })).toBe(false);
    expect(cardDetailsReady({ ...card, terminalPicked: true, terminalCount: 2 })).toBe(true);
    expect(cardDetailsReady({ ...card, reference: "A25", terminalCount: 0 })).toBe(false);
    expect(cardDetailsReady({ ...card, last4: "12", terminalCount: 0 })).toBe(false);
  });

  it("lists card payments per EDC machine, and machine-less ones apart", () => {
    const text = printed(doc([
      { bank: "BCA", name: "EDC 1", count: 1, amount: 50_000 },
      { bank: null, name: null, count: 1, amount: 60_000 },
    ]));
    expect(text).toContain("EDC per mesin");
    expect(text).toMatch(/BCA · EDC 1 \(1\)\s+50\.000/);
    expect(text).toMatch(/Tanpa mesin \(1\)\s+60\.000/);
  });

  it("prints a report of an older job without the section", () => {
    expect(printed(doc())).not.toContain("EDC per mesin");
  });
});

describe.skipIf(!testDatabaseUrl)("EDC machines per store against PostgreSQL", () => {
  let db: Kysely<DB>;
  let deviceToken = "";
  let session = "";
  let membershipId = "";
  let shiftId = "";
  let dish = "";
  const terminal: Record<string, string> = {};
  let otherMerchant = "";
  let otherStore = "";
  let otherTerminal = "";
  let secondStore = "";

  const call = async (method: string, route: string, opts: { body?: unknown; key?: string; now?: Date } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = opts.key ?? randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: opts.now ?? NOON, orderBaseUrl: null });
    return { status: response.status, body: (await response.json()) as { data?: Loose; error?: { code: string; message: string; details: Loose } } };
  };
  const data = async (reply: Promise<Awaited<ReturnType<typeof call>>>) => {
    const r = await reply;
    if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body.error)}`);
    return r.body.data;
  };
  const owner = () => ({ merchantId: MERCHANT, membershipId });
  const newOrder = async (price: number) => {
    const created = await data(call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [{ id: randomUUID(), dishId: dish, qty: 1 }], printKitchen: false } }));
    expect(created.order.grandTotal).toBe(price);
    return created.order.id as string;
  };
  const card = (orderId: string, amount: number, extra: Record<string, unknown> = {}) => ({
    id: randomUUID(), orderId, method: "edc_debit", amount, referenceNo: `A${amount}`, ...extra,
  });

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    dish = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Nasi Goreng Kampung", base_price: 150_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Makanan" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dish }).execute();
    await db.insertInto("merchant_payment_methods").values([
      { merchant_id: MERCHANT, payment_method_code: "cash_at_counter" },
      { merchant_id: MERCHANT, payment_method_code: "edc_debit" },
    ]).execute();
    const user = await db.insertInto("users").values({ email: "budi@nostro.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    membershipId = (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    secondStore = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KMG", name: "Nostro Kemang" }).returning("id").executeTakeFirstOrThrow()).id;

    otherMerchant = (await db.insertInto("merchants").values({ name: "Kopi Lain", slug: "kopi-lain" }).returning("id").executeTakeFirstOrThrow()).id;
    otherStore = (await db.insertInto("stores").values({ merchant_id: otherMerchant, code: "LN1", name: "Kopi Lain Pusat" }).returning("id").executeTakeFirstOrThrow()).id;

    const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, NOON);
    session = "";
    deviceToken = (await data(call("POST", "devices/pair", { body: { pairingCode: registered.pairingCode } }))).deviceToken;
    session = (await data(call("POST", "auth/login", { body: { email: "budi@nostro.test", password: PASSWORD } }))).sessionToken;
    shiftId = randomUUID();
    await data(call("POST", "shifts", { body: { id: shiftId, openingCash: 100_000 } }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("takes a card as before while the store has no machine listed, counted without one (review of #208)", async () => {
    // Every store starts here at deploy: no machine in Studio yet. The card goes through as it did before
    // ADR-055, with no edcTerminalId, and the shift counts it under "Tanpa mesin".
    expect((await data(call("GET", "sync/pull"))).edcTerminals).toEqual([]);
    const orderId = await newOrder(150_000);
    const paid = await data(call("POST", "payments", { body: card(orderId, 25_000) }));
    expect(paid.payment).toMatchObject({ amount: 25_000, edcTerminalId: null, referenceNo: "A25000" });
    const shift = await data(call("GET", `shifts/${shiftId}`));
    expect(shift.edcTerminals).toEqual([{ terminalId: null, bank: null, name: null, count: 1, amount: 25_000 }]);
  });

  it("keeps each store's machines in Studio, with one active machine per name", async () => {
    terminal.bca = await saveEdcTerminal(db, owner(), STORE, { bank: " BCA ", name: "EDC  1", isActive: true });
    terminal.mandiri = await saveEdcTerminal(db, owner(), STORE, { bank: "Mandiri", name: "EDC 2", isActive: true });
    terminal.old = await saveEdcTerminal(db, owner(), STORE, { bank: "BRI", name: "EDC lama", isActive: true });
    expect(await listEdcTerminals(db, MERCHANT, STORE)).toEqual([
      { id: terminal.bca, bank: "BCA", name: "EDC 1", isActive: true },
      { id: terminal.mandiri, bank: "Mandiri", name: "EDC 2", isActive: true },
      { id: terminal.old, bank: "BRI", name: "EDC lama", isActive: true },
    ]);
    await expect(saveEdcTerminal(db, owner(), STORE, { bank: "BNI", name: "edc 1", isActive: true })).rejects.toThrow(EdcTerminalError);
    await expect(saveEdcTerminal(db, owner(), STORE, { bank: "", name: "EDC 3", isActive: true })).rejects.toThrow("Isi nama bank");
    // Another store of the same merchant may reuse the name.
    await saveEdcTerminal(db, owner(), secondStore, { bank: "BCA", name: "EDC 1", isActive: true });

    const audit = await db.selectFrom("settings_audit_log").select(["new_value"]).where("table_name", "=", "store_edc_terminals").where("record_id", "=", terminal.bca).executeTakeFirstOrThrow();
    expect(audit.new_value).toMatchObject({ bank: "BCA", name: "EDC 1", isActive: true });
  });

  it("never lets staff change another merchant's or another store's machines", async () => {
    otherTerminal = await saveEdcTerminal(db, { merchantId: otherMerchant, membershipId: null }, otherStore, { bank: "BCA", name: "EDC 1", isActive: true });
    await expect(saveEdcTerminal(db, owner(), otherStore, { bank: "BCA", name: "Punya saya", isActive: true })).rejects.toThrow(StoreAccessError);
    // An id from another merchant is not found under this merchant's store.
    await expect(saveEdcTerminal(db, owner(), STORE, { id: otherTerminal, bank: "BCA", name: "EDC 9", isActive: true })).rejects.toThrow("tidak ditemukan");

    // Staff limited to the Kemang store cannot edit Tebet's machines.
    const user = await db.insertInto("users").values({ email: "sari@nostro.test", full_name: "Sari" }).returning("id").executeTakeFirstOrThrow();
    const limited = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: MERCHANT, membership_id: limited.id, store_id: secondStore }).execute();
    await expect(saveEdcTerminal(db, { merchantId: MERCHANT, membershipId: limited.id }, STORE, { bank: "BCA", name: "EDC 5", isActive: true })).rejects.toThrow(StoreAccessError);
  });

  it("keeps the cap on active machines when one is switched back on (review of #208)", async () => {
    const actor = { merchantId: otherMerchant, membershipId: null };
    const spare = await saveEdcTerminal(db, actor, otherStore, { bank: "BCA", name: "Cadangan", isActive: true });
    await saveEdcTerminal(db, actor, otherStore, { id: spare, bank: "BCA", name: "Cadangan", isActive: false });
    const active = (await listEdcTerminals(db, otherMerchant, otherStore)).filter((t) => t.isActive).length;
    for (let n = active; n < EDC_TERMINALS_MAX; n++) {
      await saveEdcTerminal(db, actor, otherStore, { bank: "BCA", name: `EDC ${n + 10}`, isActive: true });
    }
    await expect(saveEdcTerminal(db, actor, otherStore, { id: spare, bank: "BCA", name: "Cadangan", isActive: true })).rejects.toThrow(`paling banyak ${EDC_TERMINALS_MAX}`);
    // Editing a machine that is already active still works at the cap.
    await saveEdcTerminal(db, actor, otherStore, { id: otherTerminal, bank: "BCA", name: "EDC 1", isActive: true });
  });

  it("tells the store's tills over the live channel when Studio changes their methods or machines", async () => {
    const listener = new Client({ connectionString: testDatabaseUrl });
    await listener.connect();
    const heard: unknown[] = [];
    listener.on("notification", (n) => heard.push(JSON.parse(n.payload ?? "null")));
    await listener.query("LISTEN counter_events");
    try {
      await saveEdcTerminal(db, owner(), STORE, { bank: "BNI", name: "EDC 4", isActive: false });
      await db.updateTable("merchant_payment_methods").set({ is_enabled: true }).where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").execute();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(heard).toContainEqual({ storeId: STORE, topic: "config" });
      expect(heard).toContainEqual({ storeId: secondStore, topic: "config" });
      expect(heard).not.toContainEqual({ storeId: otherStore, topic: "config" });
    } finally {
      await listener.end();
    }
  });

  it("hands the device the store's active machines only", async () => {
    await saveEdcTerminal(db, owner(), STORE, { id: terminal.old, bank: "BRI", name: "EDC lama", isActive: false });
    const snapshot = await data(call("GET", "sync/pull"));
    expect(snapshot.edcTerminals).toEqual([
      { id: terminal.bca, bank: "BCA", name: "EDC 1" },
      { id: terminal.mandiri, bank: "Mandiri", name: "EDC 2" },
    ]);
  });

  it("refuses a card payment without a machine, with another store's or a switched-off one, and cash with one", async () => {
    const orderId = await newOrder(150_000);
    const missing = await call("POST", "payments", { body: card(orderId, 50_000) });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.details).toMatchObject({ reason: "edc_terminal_required" });
    const foreign = await call("POST", "payments", { body: card(orderId, 50_000, { edcTerminalId: otherTerminal }) });
    expect(foreign.body.error).toMatchObject({ code: "unprocessable", details: { reason: "edc_terminal_unknown" } });
    const off = await call("POST", "payments", { body: card(orderId, 50_000, { edcTerminalId: terminal.old }) });
    expect(off.body.error).toMatchObject({ code: "unprocessable", details: { reason: "edc_terminal_inactive" } });
    const cash = await call("POST", "payments", { body: { id: randomUUID(), orderId, method: "cash_at_counter", amount: 50_000, edcTerminalId: terminal.bca } });
    expect(cash.status).toBe(400);
    const none = await db.selectFrom("payments").select("id").where("order_id", "=", orderId).execute();
    expect(none).toEqual([]);
  });

  it("splits a bill across two machines and cash, and the shift shows each machine", async () => {
    const orderId = await newOrder(150_000);
    const first = card(orderId, 50_000, { edcTerminalId: terminal.bca });
    const key = randomUUID();
    const paid = await data(call("POST", "payments", { body: first, key }));
    expect(paid.payment).toMatchObject({ amount: 50_000, edcTerminalId: terminal.bca });
    // The same payment sent again (its answer was lost) is the same payment.
    expect((await data(call("POST", "payments", { body: first, key }))).payment.id).toBe(first.id);
    await data(call("POST", "payments", { body: card(orderId, 60_000, { edcTerminalId: terminal.mandiri }) }));
    const last = await data(call("POST", "payments", { body: { id: randomUUID(), orderId, method: "cash_at_counter", amount: 40_000, tendered: 50_000 } }));
    expect(last.order).toMatchObject({ paymentStatus: "paid", outstanding: 0 });

    const shift = await data(call("GET", `shifts/${shiftId}`));
    expect(shift.edcTerminals).toEqual([
      { terminalId: terminal.bca, bank: "BCA", name: "EDC 1", count: 1, amount: 50_000 },
      { terminalId: terminal.mandiri, bank: "Mandiri", name: "EDC 2", count: 1, amount: 60_000 },
      { terminalId: null, bank: null, name: null, count: 1, amount: 25_000 },
    ]);
    expect(shift.cashSales).toBe(40_000);
  });

  it("takes an approval code of 4 to 8 letters or digits, and the card's last four digits", async () => {
    const orderId = await newOrder(150_000);
    for (const referenceNo of ["AB1", "ABCDEFGH9", "AB-12", ""]) {
      const refused = await call("POST", "payments", { body: card(orderId, 10_000, { referenceNo, edcTerminalId: terminal.bca }) });
      expect(refused.status).toBe(400);
    }
    expect((await call("POST", "payments", { body: card(orderId, 10_000, { referenceNo: "Q7Z9", edcTerminalId: terminal.bca, cardLast4: "12a4" }) })).status).toBe(400);
    const taken = await data(call("POST", "payments", { body: card(orderId, 150_000, { referenceNo: " q7z9x ", edcTerminalId: terminal.bca, cardLast4: "4821" }) }));
    expect(taken.payment).toMatchObject({ referenceNo: "Q7Z9X" });
    const row = await db.selectFrom("payments").select(["card_last4"]).where("id", "=", taken.payment.id).executeTakeFirstOrThrow();
    expect(row.card_last4).toBe("4821");
  });

  it("warns when an approval code was already used on the same machine today, and takes it once confirmed", async () => {
    const orderId = await newOrder(150_000);
    const again = { id: randomUUID(), orderId, method: "edc_debit", amount: 10_000, referenceNo: " a50000", edcTerminalId: terminal.bca };
    const warned = await call("POST", "payments", { body: again });
    expect(warned.body.error).toMatchObject({ code: "invalid_state", details: { reason: "edc_reference_used" } });
    // The same code on another machine is another card.
    await data(call("POST", "payments", { body: { ...again, id: randomUUID(), edcTerminalId: terminal.mandiri } }));
    await data(call("POST", "payments", { body: { ...again, confirmDuplicateReference: true } }));
    // Paid off in cash so the totals below stay about the machines.
    await data(call("POST", "payments", { body: { id: randomUUID(), orderId, method: "cash_at_counter", amount: 130_000 } }));
  });

  it("keeps offline card payments: one on a machine switched off since, one from an older build without a machine", async () => {
    const orderId = await newOrder(150_000);
    const command = (time: string, payload: unknown) => ({ commandId: randomUUID(), type: "payment.create", membershipId, deviceCreatedAt: `${DAY}T${time}+07:00`, payload });
    const pushed = await data(call("POST", "sync/push", {
      now: new Date(`${DAY}T13:00:00+07:00`),
      body: { commands: [
        command("12:30:00", { ...card(orderId, 70_000), edcTerminalId: terminal.old, shiftId }),
        command("12:31:00", { ...card(orderId, 80_000, { cardLast4: "12" }), shiftId }),
        command("12:32:00", { ...card(orderId, 1, { edcTerminalId: otherTerminal }), shiftId }),
      ] },
    }));
    expect(pushed.results.map((r: Loose) => r.status)).toEqual(["applied", "applied", "rejected"]);
    // An unreadable last four from the tablet is dropped, not the charged sale.
    const kept = await db.selectFrom("payments").select("card_last4").where("order_id", "=", orderId).where("amount", "=", "80000").executeTakeFirstOrThrow();
    expect(kept.card_last4).toBeNull();

    const shift = await data(call("GET", `shifts/${shiftId}`));
    expect(shift.edcTerminals).toEqual([
      { terminalId: terminal.bca, bank: "BCA", name: "EDC 1", count: 3, amount: 210_000 },
      { terminalId: terminal.old, bank: "BRI", name: "EDC lama", count: 1, amount: 70_000 },
      { terminalId: terminal.mandiri, bank: "Mandiri", name: "EDC 2", count: 2, amount: 70_000 },
      { terminalId: null, bank: null, name: null, count: 2, amount: 105_000 },
    ]);
  });

  it("freezes the totals per machine in the day close", async () => {
    const closed = await data(call("POST", "day-closings", { body: { businessDate: DAY, allowOpenShifts: true } }));
    expect(closed.edcTerminals).toEqual([
      { terminalId: terminal.bca, bank: "BCA", name: "EDC 1", count: 3, amount: 210_000, refundAmount: 0 },
      { terminalId: terminal.old, bank: "BRI", name: "EDC lama", count: 1, amount: 70_000, refundAmount: 0 },
      { terminalId: terminal.mandiri, bank: "Mandiri", name: "EDC 2", count: 2, amount: 70_000, refundAmount: 0 },
      { terminalId: null, bank: null, name: null, count: 2, amount: 105_000, refundAmount: 0 },
    ]);
    // Per method still adds up to the same card total.
    expect(closed.payments.find((p: Loose) => p.method === "edc_debit")).toMatchObject({ count: 8, amount: 455_000 });
    // A renamed machine does not change a closed day.
    await saveEdcTerminal(db, owner(), STORE, { id: terminal.bca, bank: "BCA", name: "EDC kasir", isActive: true });
    const again = await data(call("GET", `day-closings/${DAY}`));
    expect(again.edcTerminals[0]).toMatchObject({ name: "EDC 1" });
    await expect(sql`UPDATE daily_closing_edc_terminals SET amount = 0`.execute(db)).rejects.toThrow();
  });
});
