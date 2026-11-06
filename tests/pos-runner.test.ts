import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/** What the POS code reports to Sentry, kept here instead. */
const captured = vi.hoisted(() => [] as { error: unknown; context: unknown }[]);
vi.mock("@/server/telemetry/posthog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/telemetry/posthog")>()),
  captureServerError: (error: unknown, context: unknown) => {
    captured.push({ error, context });
  },
}));

import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { cancelOrder } from "@/server/counter/orders";
import type { CounterContext } from "@/server/counter/context";
import { PRICE_CHANNELS, posTargetFor, type PosIntegrationRow } from "@/server/pos/factory";
import { OWN_CHANNELS } from "@/server/stores/config";
import type { EsbTransport } from "@/server/pos/esb/adapter";
import { runOrderPushJob } from "@/server/pos/jobs";
import { MAX_ATTEMPTS, RUN_LEASE_FLOOR_MS, enqueueOrderPush } from "@/server/pos/jobs";
import { MenuPushError, PUSH_MENU, enqueueMenuPush, loadPosMenu, runMenuPushJob, storePosPanel } from "@/server/pos/menu-jobs";
import { REDACTED } from "@/server/pos/redact";
import type { PosError } from "@/server/pos/types";
import { runPosTick } from "@/server/pos/runner";
import { EsbPosAdapter } from "@/server/pos/esb/adapter";
import { FixtureEsbTransport } from "@/server/pos/esb/fixture-transport";
import { HttpEsbTransport } from "@/server/pos/esb/http-transport";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const TOKEN = "esb-runner-token-8c1e4b";
const env = { ESB_NOSTRO_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv;

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fake ESB reached over HTTP: answers from a queue first, then accepts everything. */
function fakeEsb() {
  const calls: Call[] = [];
  const replies: (() => Response | Promise<Response>)[] = [];
  let next = 1;
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: init?.headers as Record<string, string>,
      body: init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
    };
    calls.push(call);
    const queued = replies.shift();
    if (queued) return queued();
    if (call.url.endsWith("/oms/menu")) return Response.json({ syncId: `SYNC-${next++}` });
    return Response.json({ orderId: `ESB-${next++}` }, { status: 201 });
  }) as typeof fetch;
  return { calls, replies, impl };
}

describe.skipIf(!testDatabaseUrl)("POS tick against PostgreSQL", () => {
  let db: Kysely<DB>;
  const ids = { merchant: "", store: "", integration: "", pizza: "", cola: "", big: "", option: "", sizeBig: "", otherMerchant: "", otherStore: "", cashier: "" };
  let orderSeq = 0;
  let esb: ReturnType<typeof fakeEsb>;
  const targetFor = (row: PosIntegrationRow) => posTargetFor(row, env, esb.impl);

  async function paidOrder(paymentStatus = "paid", grandTotal = 125000) {
    const order = await db
      .insertInto("orders")
      .values({
        merchant_id: ids.merchant,
        store_id: ids.store,
        channel: "takeaway",
        business_date: "2026-09-26",
        rounding_mode: "none",
        order_no: `R-${++orderSeq}`,
        subtotal: 125000,
        grand_total: grandTotal,
        status: "placed",
        payment_status: paymentStatus,
        customer_name: "Rina",
        customer_phone: "081234567890",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const top = await db
      .insertInto("order_items")
      .values({ order_id: order.id, dish_id: ids.pizza, name_snapshot: "Pizza Bundle", unit_price: 120000, qty: 1, line_total: 120000 })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("order_items")
      .values({
        order_id: order.id,
        parent_order_item_id: top.id,
        customization_option_id: ids.option,
        depth: 1,
        dish_id: ids.cola,
        name_snapshot: "Coca Cola",
        unit_price: 5000,
        qty: 1,
        line_total: 5000,
      })
      .execute();
    return order.id;
  }

  const job = (id: string) => db.selectFrom("integration_jobs").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const order = (id: string) => db.selectFrom("orders").select(["status", "payment_status"]).where("id", "=", id).executeTakeFirstOrThrow();
  const setConfig = (config: object, credentialsRef: string | null = "env:ESB_NOSTRO_TOKEN") =>
    db.updateTable("integrations").set({ config: JSON.stringify(config), credentials_ref: credentialsRef }).where("id", "=", ids.integration).execute();
  const live = { mode: "live", base_url: "https://oms.example.test" };
  /** One millisecond past the job's next run, read back from the database (see pos-jobs.test.ts). */
  const dueAt = async (jobId: string) => new Date(new Date((await job(jobId)).next_run_at).getTime() + 1);
  const actor = () => ({ merchantId: ids.merchant, membershipId: null });
  /** A Counter command context for the Tebet store, run inside `trx`. */
  const counter = (trx: Kysely<DB>): CounterContext => ({
    db: trx,
    device: {
      id: "d1",
      code: "K1",
      name: "Kasir 1",
      storeId: ids.store,
      storeCode: "TEBET",
      storeName: "Tebet",
      timezone: "Asia/Jakarta",
      merchantId: ids.merchant,
      merchantSlug: "nostro",
      merchantName: "Nostro",
    },
    actor: {
      sessionId: null,
      membershipId: ids.cashier,
      userId: "u1",
      fullName: "Kasir",
      email: "kasir@nostro.test",
      roleName: "Kasir",
      permissions: new Set(["order.cancel"]),
    },
    now: new Date(),
    at: new Date(),
    offline: false,
    orderBaseUrl: null,
  });

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    ids.merchant = (await db.insertInto("merchants").values({ name: "Nostro", slug: "nostro" }).returning("id").executeTakeFirstOrThrow()).id;
    ids.store = (await db.insertInto("stores").values({ merchant_id: ids.merchant, code: "TEBET", name: "Tebet" }).returning("id").executeTakeFirstOrThrow()).id;
    ids.integration = (await db.insertInto("integrations").values({ merchant_id: ids.merchant, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow()).id;
    ids.otherMerchant = (await db.insertInto("merchants").values({ name: "Other", slug: "other" }).returning("id").executeTakeFirstOrThrow()).id;
    ids.otherStore = (await db.insertInto("stores").values({ merchant_id: ids.otherMerchant, code: "X", name: "X" }).returning("id").executeTakeFirstOrThrow()).id;

    const [pizza, cola, big] = await db
      .insertInto("dishes")
      .values([
        { merchant_id: ids.merchant, name: "Pizza Bundle", base_price: 120000 },
        { merchant_id: ids.merchant, name: "Coca Cola", base_price: 15000, kind: "modifier" },
        { merchant_id: ids.merchant, name: "Big", base_price: 0, kind: "modifier" },
      ])
      .returning("id")
      .execute();
    ids.pizza = pizza.id;
    ids.cola = cola.id;
    ids.big = big.id;
    const category = await db.insertInto("categories").values({ merchant_id: ids.merchant, name: "Pizza" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: ids.pizza }).execute();
    // The store sells the pizza for 110.000 dine in; the POS menu carries that price.
    await db.insertInto("store_dish_prices").values({ store_id: ids.store, dish_id: ids.pizza, channel: "dine_in", price: 110000 }).execute();
    const drinks = await db
      .insertInto("customization_groups")
      .values({ merchant_id: ids.merchant, parent_dish_id: ids.pizza, name: "Minuman", min_select: 1 })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.option = (await db
      .insertInto("customization_options")
      .values({ merchant_id: ids.merchant, group_id: drinks.id, child_dish_id: ids.cola, price_delta: 5000 })
      .returning("id")
      .executeTakeFirstOrThrow()).id;
    const size = await db
      .insertInto("customization_groups")
      .values({ merchant_id: ids.merchant, parent_dish_id: ids.cola, name: "Ukuran" })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.sizeBig = (await db
      .insertInto("customization_options")
      .values({ merchant_id: ids.merchant, group_id: size.id, child_dish_id: ids.big, price_delta: 3000 })
      .returning("id")
      .executeTakeFirstOrThrow()).id;
    const user = await db.insertInto("users").values({ email: "kasir@nostro.test", full_name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: ids.merchant, name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    ids.cashier = (await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: ids.merchant, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow()).id;
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: ids.integration, entity_type: "store", entity_id: ids.store, external_code: "NOSTRO-TEBET" },
        { integration_id: ids.integration, entity_type: "dish", entity_id: ids.pizza, external_code: "P01" },
        { integration_id: ids.integration, entity_type: "customization_option", entity_id: ids.option, external_code: "C01" },
        { integration_id: ids.integration, entity_type: "customization_option", entity_id: ids.sizeBig, external_code: "C02" },
      ])
      .execute();
  });

  beforeEach(async () => {
    esb = fakeEsb();
    captured.length = 0;
    // Each test starts with nothing left due from the one before.
    await db.updateTable("integration_jobs").set({ status: "dead", last_error: "reset" }).where("status", "!=", "succeeded").execute();
    await setConfig(live);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("pushes a due order over HTTP and keeps the exchange on the job without the token or the phone", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;

    const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(report.orders).toMatchObject({ succeeded: 1, retry: 0, dead: 0 });
    expect(report.errors).toEqual([]);
    expect(esb.calls).toHaveLength(1);
    expect(esb.calls[0]).toMatchObject({
      url: "https://oms.example.test/oms/orders",
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Idempotency-Key": orderId },
      body: { branchCode: "NOSTRO-TEBET", customer: { name: "Rina" } },
    });
    expect(JSON.stringify(esb.calls[0].body)).not.toContain("081234567890");

    const row = await job(jobId);
    expect(row).toMatchObject({ status: "succeeded", external_ref: "ESB-1" });
    expect(row.request).toMatchObject({
      payload: { orderId, storeCode: "NOSTRO-TEBET" },
      sent: [{ url: "https://oms.example.test/oms/orders", headers: { Authorization: REDACTED }, body: { branchCode: "NOSTRO-TEBET" } }],
    });
    expect(row.response).toMatchObject({ outcome: { posOrderId: "ESB-1" }, received: [{ status: 201, body: { orderId: "ESB-1" } }] });
    expect(JSON.stringify([row.request, row.response])).not.toContain(TOKEN);
    expect(JSON.stringify([row.request, row.response])).not.toContain("081234567890");
    expect(await order(orderId)).toEqual({ status: "sent_to_pos", payment_status: "paid" });
  });

  it("retries a failing push with backoff, then marks the order pos_failed and leaves it paid", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    for (let i = 0; i < MAX_ATTEMPTS; i++) esb.replies.push(() => Response.json({ error: "busy" }, { status: 503 }));

    let now = new Date(Date.now() + 1);
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const report = await runPosTick(db, { targetFor, now });
      expect(report.orders[attempt < MAX_ATTEMPTS ? "retry" : "dead"]).toBe(1);
      // Not due again until its backoff has passed.
      if (attempt < MAX_ATTEMPTS) expect((await runPosTick(db, { targetFor, now })).orders.retry).toBe(0);
      now = await dueAt(jobId);
    }
    expect(esb.calls).toHaveLength(MAX_ATTEMPTS);
    const row = await job(jobId);
    expect(row).toMatchObject({ status: "dead", attempts: MAX_ATTEMPTS, last_error: "ESB replied 503 to POST /oms/orders" });
    expect(row.response).toMatchObject({ outcome: { retryable: true, detail: { error: "busy" } }, received: [{ status: 503 }] });
    expect(await order(orderId)).toEqual({ status: "pos_failed", payment_status: "paid" });
  });

  it("leaves jobs queued and reports the integration when a live one has no token", async () => {
    await setConfig(live, "env:ESB_NOT_SET");
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(report.held).toEqual([ids.integration]);
    expect(report.errors).toEqual([{ integrationId: ids.integration, jobId: null, message: "ESB_NOT_SET is not set" }]);
    expect(esb.calls).toHaveLength(0);
    expect(await job(jobId)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await order(orderId)).toEqual({ status: "placed", payment_status: "paid" });
  });

  it("still runs other merchants' pushes while one integration's jobs are held", async () => {
    await setConfig(live, "env:ESB_NOT_SET");
    for (let i = 0; i < 3; i++) await enqueueOrderPush(db, await paidOrder());

    // Another merchant on the fixture, with one order due.
    const other = await db.insertInto("integrations").values({ merchant_id: ids.otherMerchant, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    const dish = await db.insertInto("dishes").values({ merchant_id: ids.otherMerchant, name: "Kopi", base_price: 20000 }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: other.id, entity_type: "store", entity_id: ids.otherStore, external_code: "OTHER-X" },
        { integration_id: other.id, entity_type: "dish", entity_id: dish.id, external_code: "K01" },
      ])
      .execute();
    const otherOrder = await db
      .insertInto("orders")
      .values({
        merchant_id: ids.otherMerchant,
        store_id: ids.otherStore,
        channel: "takeaway",
        business_date: "2026-09-26",
        rounding_mode: "none",
        order_no: "X-1",
        subtotal: 20000,
        grand_total: 20000,
        status: "placed",
        payment_status: "paid",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("order_items")
      .values({ order_id: otherOrder.id, dish_id: dish.id, name_snapshot: "Kopi", unit_price: 20000, qty: 1, line_total: 20000 })
      .execute();
    const otherJob = (await enqueueOrderPush(db, otherOrder.id))!;

    try {
      const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1), limit: 1 });
      expect(report.held).toEqual([ids.integration]);
      expect(report.orders.succeeded).toBe(1);
      expect((await job(otherJob)).status).toBe("succeeded");
      expect(await order(otherOrder.id)).toEqual({ status: "sent_to_pos", payment_status: "paid" });
    } finally {
      await db.updateTable("integrations").set({ status: "paused" }).where("id", "=", other.id).execute();
    }
  });

  it("holds the jobs of a paused integration without reporting an error", async () => {
    await db.updateTable("integrations").set({ status: "paused" }).where("id", "=", ids.integration).execute();
    try {
      // Nothing new is queued for a paused integration...
      expect(await enqueueOrderPush(db, await paidOrder())).toBeNull();
    } finally {
      await db.updateTable("integrations").set({ status: "active" }).where("id", "=", ids.integration).execute();
    }
    // ...and what was queued before the pause waits.
    const jobId = (await enqueueOrderPush(db, await paidOrder()))!;
    await db.updateTable("integrations").set({ status: "paused" }).where("id", "=", ids.integration).execute();
    try {
      const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
      expect(report).toMatchObject({ held: [ids.integration], errors: [] });
      expect(await job(jobId)).toMatchObject({ status: "queued", attempts: 0 });
    } finally {
      await db.updateTable("integrations").set({ status: "active" }).where("id", "=", ids.integration).execute();
    }
  });

  it("uses the fixture, and calls nobody, when the integration is not set to live", async () => {
    await setConfig({});
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) })).orders.succeeded).toBe(1);
    expect(esb.calls).toHaveLength(0);
    expect((await job(jobId)).external_ref).toMatch(/^FIXTURE-/);
  });

  it("does not send an order the Counter cancelled after it was queued, and counts the job as skipped", async () => {
    // Nothing to pay: the one order ESB may have that Counter can still cancel (owner, 20 Okt: only paid orders go).
    const orderId = await paidOrder("pay_at_counter", 0);
    const jobId = (await enqueueOrderPush(db, orderId))!;
    await db.transaction().execute((trx) => cancelOrder(counter(trx), { orderId, reason: "Tamu batal" }));
    expect(await order(orderId)).toEqual({ status: "cancelled", payment_status: "unpaid" });

    const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(report.orders).toEqual({ succeeded: 0, retry: 0, dead: 0, skipped: 1 });
    expect(report.errors).toEqual([]);
    expect(esb.calls).toHaveLength(0);
    expect(await job(jobId)).toMatchObject({ status: "dead", last_error: "order cancelled before push", external_ref: null });
    expect(await order(orderId)).toEqual({ status: "cancelled", payment_status: "unpaid" });
    // Nothing is left due for it.
    expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 60 * 60_000) })).orders.skipped).toBe(0);
  });

  it("does not send an order refunded after it was queued, and leaves it as it is", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    await db.updateTable("orders").set({ payment_status: "refunded" }).where("id", "=", orderId).execute();

    const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(report.orders).toEqual({ succeeded: 0, retry: 0, dead: 0, skipped: 1 });
    expect(esb.calls).toHaveLength(0);
    expect(await job(jobId)).toMatchObject({ status: "dead", last_error: "order payment refunded before push" });
    expect(await order(orderId)).toEqual({ status: "placed", payment_status: "refunded" });
  });

  it("holds the jobs and reports the integration when its mode is not exactly live or fixture", async () => {
    for (const mode of ["Live", "LIVE", true]) {
      await setConfig({ ...live, mode });
      const orderId = await paidOrder();
      const jobId = (await enqueueOrderPush(db, orderId))!;
      const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
      expect(report.held).toEqual([ids.integration]);
      expect(report.errors).toEqual([{ integrationId: ids.integration, jobId: null, message: `config.mode must be "live" or "fixture", not ${JSON.stringify(mode)}` }]);
      expect(report.orders.succeeded).toBe(0);
      expect(esb.calls).toHaveLength(0);
      expect(await job(jobId)).toMatchObject({ status: "queued", attempts: 0, external_ref: null });
      expect(await order(orderId)).toEqual({ status: "placed", payment_status: "paid" });
      expect(await storePosPanel(db, ids.merchant, ids.store, env)).toMatchObject({ mode: null, configError: expect.stringContaining("config.mode") });
      await db.updateTable("integration_jobs").set({ status: "dead", last_error: "reset" }).where("id", "=", jobId).execute();
    }
  });

  it("holds the jobs when the POS price channel is not a channel", async () => {
    await setConfig({ ...live, price_channel: "Dine_In" });
    const jobId = (await enqueueMenuPush(db, actor(), ids.store))!;
    const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(report.held).toEqual([ids.integration]);
    expect(report.errors[0].message).toContain("config.price_channel");
    expect(esb.calls).toHaveLength(0);
    expect(await job(jobId)).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("takes POS prices only from the channels a store can switch on", async () => {
    expect([...PRICE_CHANNELS].sort()).toEqual([...OWN_CHANNELS].sort());
    const rows = await db.selectFrom("channels").select("code").execute();
    expect(rows.map((row) => row.code)).toEqual(expect.arrayContaining([...PRICE_CHANNELS]));
  });

  it("shows a live integration with no base URL or credentials as set up wrongly, as the runner does", async () => {
    await setConfig({ mode: "live" }, null);
    expect(await storePosPanel(db, ids.merchant, ids.store, env)).toMatchObject({ mode: null, configError: "config.base_url is missing" });
    await setConfig(live, null);
    expect(await storePosPanel(db, ids.merchant, ids.store, env)).toMatchObject({ mode: null, configError: expect.stringContaining("credentials_ref") });
    await setConfig(live, "env:ESB_NOSTRO_TOKEN");
    expect(await storePosPanel(db, ids.merchant, ids.store, {} as NodeJS.ProcessEnv)).toMatchObject({ mode: null, configError: "ESB_NOSTRO_TOKEN is not set" });
    expect(await storePosPanel(db, ids.merchant, ids.store, env)).toMatchObject({ mode: "live", configError: null });
  });

  it("makes a Counter cancel wait for a push that is on the wire, so it is never sent after the cancel", async () => {
    // Nothing to pay: the one order ESB may have that Counter can still cancel (owner, 20 Okt: only paid orders go).
    const orderId = await paidOrder("pay_at_counter", 0);
    const jobId = (await enqueueOrderPush(db, orderId))!;
    let entered!: () => void;
    const inSend = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const pausing: EsbTransport = {
      async send() {
        entered();
        await gate;
        return { status: 201, body: { orderId: "ESB-PAUSED" } };
      },
    };
    const push = runOrderPushJob(db, jobId, new EsbPosAdapter(pausing), new Date(Date.now() + 1));
    await inSend;

    // The cashier cancels while the push is on the wire: the cancel waits for the order row.
    let cancelled = false;
    const cancel = db
      .transaction()
      .execute((trx) => cancelOrder(counter(trx), { orderId, reason: "Tamu batal" }))
      .then(() => (cancelled = true));
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(cancelled).toBe(false);
      expect(await order(orderId)).toEqual({ status: "placed", payment_status: "pay_at_counter" });
    } finally {
      release();
    }
    expect(await push).toBe("succeeded");
    await cancel;
    // The true sequence: sent to the POS, then cancelled. Never "succeeded" for an order cancelled before the send.
    expect(await job(jobId)).toMatchObject({ status: "succeeded", external_ref: "ESB-PAUSED" });
    expect(await order(orderId)).toEqual({ status: "cancelled", payment_status: "unpaid" });
    const history = await db.selectFrom("order_status_history").select("to_status").where("order_id", "=", orderId).orderBy("created_at").orderBy("id").execute();
    expect(history.map((row) => row.to_status)).toEqual(["sent_to_pos", "cancelled"]);
  });

  it("does not send a push whose order the Counter cancelled while the push waited for the order row", async () => {
    // Nothing to pay: the one order ESB may have that Counter can still cancel (owner, 20 Okt: only paid orders go).
    const orderId = await paidOrder("pay_at_counter", 0);
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const transport = new FixtureEsbTransport();
    // The cancel holds the order row first; the push waits for it, then sees the cancel.
    let push!: Promise<unknown>;
    await db.transaction().execute(async (trx) => {
      await cancelOrder(counter(trx), { orderId, reason: "Tamu batal" });
      push = runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1));
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(await push).toBe("skipped");
    expect(transport.requests).toHaveLength(0);
    expect(await job(jobId)).toMatchObject({ status: "dead", last_error: "order cancelled before push" });
  });

  it("keeps a token the POS echoes behind a JSON escape out of the job row and Sentry", async () => {
    const escaped = [...TOKEN].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    const mixed = `${TOKEN.slice(0, 4)}\\u${TOKEN.charCodeAt(4).toString(16).padStart(4, "0")}${TOKEN.slice(5)}`;
    esb.replies.push(
      () =>
        new Response(`{"message":"bad token ${escaped}","errors":["${mixed}"],"headers":{"X-Auth":"Bearer ${mixed}"}}`, {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    );
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) })).orders.dead).toBe(1);

    const row = await job(jobId);
    expect(row.response).toMatchObject({ outcome: { detail: { message: `bad token ${REDACTED}`, errors: [REDACTED] } } });
    expect(JSON.stringify([row.request, row.response, row.last_error])).not.toContain(TOKEN);
    expect(captured).toHaveLength(1);
    const reported = captured[0].error as PosError;
    expect(JSON.stringify({ message: reported.message, stack: reported.stack, detail: reported.detail, context: captured[0].context })).not.toContain(TOKEN);
    expect(reported.detail).toMatchObject({ headers: { "X-Auth": `Bearer ${REDACTED}` } });
  });

  it("keeps a push the POS accepted succeeded when marking the order sent fails, and does not send it again", async () => {
    await sql`
      CREATE FUNCTION test_fail_sent_to_pos() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'database went away'; END $$;
      CREATE TRIGGER test_fail_sent_to_pos BEFORE UPDATE ON orders
        FOR EACH ROW WHEN (NEW.status = 'sent_to_pos') EXECUTE FUNCTION test_fail_sent_to_pos();
    `.execute(db);
    try {
      const orderId = await paidOrder();
      const jobId = (await enqueueOrderPush(db, orderId))!;
      const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
      expect(report.orders).toMatchObject({ succeeded: 1, retry: 0, dead: 0 });
      expect(await job(jobId)).toMatchObject({ status: "succeeded", external_ref: "ESB-1", last_error: null });
      expect(await order(orderId)).toEqual({ status: "placed", payment_status: "paid" });
      expect(captured).toHaveLength(1);
      expect((captured[0].error as Error).message).toContain("database went away");

      // Not due again, so the next pass sends nothing.
      await runPosTick(db, { targetFor, now: new Date(Date.now() + 60 * 60_000) });
      expect(esb.calls).toHaveLength(1);
    } finally {
      await sql`DROP TRIGGER test_fail_sent_to_pos ON orders; DROP FUNCTION test_fail_sent_to_pos();`.execute(db);
    }
  });

  it("takes due jobs in turns across integrations, so one backlog does not hold up another merchant", async () => {
    for (let i = 0; i < 25; i++) await enqueueOrderPush(db, await paidOrder());
    const merchant = await db.insertInto("merchants").values({ name: "Kedai B", slug: "kedai-b" }).returning("id").executeTakeFirstOrThrow();
    const store = await db.insertInto("stores").values({ merchant_id: merchant.id, code: "B1", name: "B1" }).returning("id").executeTakeFirstOrThrow();
    const integration = await db.insertInto("integrations").values({ merchant_id: merchant.id, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    const dish = await db.insertInto("dishes").values({ merchant_id: merchant.id, name: "Teh", base_price: 10000 }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: integration.id, entity_type: "store", entity_id: store.id, external_code: "B-1" },
        { integration_id: integration.id, entity_type: "dish", entity_id: dish.id, external_code: "T01" },
      ])
      .execute();
    const bOrder = await db
      .insertInto("orders")
      .values({
        merchant_id: merchant.id,
        store_id: store.id,
        channel: "takeaway",
        business_date: "2026-09-26",
        rounding_mode: "none",
        order_no: "B-1",
        subtotal: 10000,
        grand_total: 10000,
        status: "placed",
        payment_status: "paid",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("order_items").values({ order_id: bOrder.id, dish_id: dish.id, name_snapshot: "Teh", unit_price: 10000, qty: 1, line_total: 10000 }).execute();
    // Queued last, so ordering by due time alone would put it behind all 25.
    const bJob = (await enqueueOrderPush(db, bOrder.id))!;
    try {
      const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1), limit: 20 });
      expect(report.orders.succeeded).toBe(20);
      expect((await job(bJob)).status).toBe("succeeded");
      expect(esb.calls).toHaveLength(19);
    } finally {
      await db.updateTable("integrations").set({ status: "paused" }).where("id", "=", integration.id).execute();
    }
  });

  /** Another merchant on the fixture, with `count` paid orders queued for its POS. */
  async function merchantWithQueuedOrders(slug: string, count: number) {
    const merchant = await db.insertInto("merchants").values({ name: slug, slug }).returning("id").executeTakeFirstOrThrow();
    const store = await db.insertInto("stores").values({ merchant_id: merchant.id, code: "S1", name: "S1" }).returning("id").executeTakeFirstOrThrow();
    const integration = await db.insertInto("integrations").values({ merchant_id: merchant.id, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    const dish = await db.insertInto("dishes").values({ merchant_id: merchant.id, name: "Teh", base_price: 10000 }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: integration.id, entity_type: "store", entity_id: store.id, external_code: `${slug}-S1` },
        { integration_id: integration.id, entity_type: "dish", entity_id: dish.id, external_code: "T01" },
      ])
      .execute();
    const jobs: string[] = [];
    for (let i = 0; i < count; i++) {
      const placed = await db
        .insertInto("orders")
        .values({
          merchant_id: merchant.id,
          store_id: store.id,
          channel: "takeaway",
          business_date: "2026-09-26",
          rounding_mode: "none",
          order_no: `${slug}-${i}`,
          subtotal: 10000,
          grand_total: 10000,
          status: "placed",
          payment_status: "paid",
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db.insertInto("order_items").values({ order_id: placed.id, dish_id: dish.id, name_snapshot: "Teh", unit_price: 10000, qty: 1, line_total: 10000 }).execute();
      jobs.push((await enqueueOrderPush(db, placed.id))!);
    }
    const pause = () => db.updateTable("integrations").set({ status: "paused" }).where("id", "=", integration.id).execute();
    return { integration: integration.id, jobs, pause };
  }

  const succeededOf = async (jobIds: string[]) =>
    (await db.selectFrom("integration_jobs").select("status").where("id", "in", jobIds).execute()).filter((row) => row.status === "succeeded").length;

  it("shares a pass's limit between integrations with due work: 10 and 10 due, limit 6, three each", async () => {
    await db.updateTable("integrations").set({ status: "paused" }).where("id", "=", ids.integration).execute();
    const a = await merchantWithQueuedOrders("fair-a", 10);
    const b = await merchantWithQueuedOrders("fair-b", 10);
    try {
      const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1), limit: 6 });
      expect(report.orders.succeeded).toBe(6);
      expect(await succeededOf(a.jobs)).toBe(3);
      expect(await succeededOf(b.jobs)).toBe(3);
    } finally {
      await a.pause();
      await b.pause();
      await db.updateTable("integrations").set({ status: "active" }).where("id", "=", ids.integration).execute();
    }
  });

  it("gives the whole limit to the only integration with due work", async () => {
    await db.updateTable("integrations").set({ status: "paused" }).where("id", "=", ids.integration).execute();
    const only = await merchantWithQueuedOrders("fair-only", 5);
    try {
      expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 1), limit: 3 })).orders.succeeded).toBe(3);
      expect(await succeededOf(only.jobs)).toBe(3);
    } finally {
      await only.pause();
      await db.updateTable("integrations").set({ status: "active" }).where("id", "=", ids.integration).execute();
    }
  });

  it("holds the order row until the transport has given up, so a cancel never lands before a POST that is still on the wire", async () => {
    // Nothing to pay: the one order ESB may have that Counter can still cancel (owner, 20 Okt: only paid orders go).
    const orderId = await paidOrder("pay_at_counter", 0);
    const jobId = (await enqueueOrderPush(db, orderId))!;
    let abortedAt = 0;
    let entered!: () => void;
    const inSend = new Promise<void>((resolve) => (entered = resolve));
    const signals: AbortSignal[] = [];
    // A POS that would accept after the transport's own abort window; like fetch, it stops on abort.
    const slow = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        signals.push(init!.signal!);
        entered();
        const timer = setTimeout(() => resolve(Response.json({ orderId: "ESB-LATE" }, { status: 201 })), 3_000);
        init!.signal!.addEventListener("abort", () => {
          abortedAt = Date.now();
          clearTimeout(timer);
          reject(new DOMException("aborted", "AbortError"));
        });
      })) as typeof fetch;
    const transport = new HttpEsbTransport(
      { baseUrl: "https://oms.example.test", token: TOKEN, authHeader: "Authorization", authScheme: "Bearer", idempotencyHeader: "Idempotency-Key", timeoutMs: 400 },
      slow,
    );
    const push = runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1));
    await inSend;
    let cancelledAt = 0;
    const cancel = db
      .transaction()
      .execute((trx) => cancelOrder(counter(trx), { orderId, reason: "Tamu batal" }))
      .then(() => (cancelledAt = Date.now()));

    expect(await push).toBe("retry");
    await cancel;
    // The transport aborted the request itself, and only then did the cancel get the row.
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);
    expect(abortedAt).toBeGreaterThan(0);
    expect(cancelledAt).toBeGreaterThanOrEqual(abortedAt);
    expect(await job(jobId)).toMatchObject({ status: "failed", last_error: "ESB unreachable: no reply within 0.4 s" });
    expect(await order(orderId)).toEqual({ status: "cancelled", payment_status: "unpaid" });

    // The retry sees the cancel and sends nothing.
    expect((await runPosTick(db, { targetFor, now: await dueAt(jobId) })).orders.skipped).toBe(1);
    expect(await job(jobId)).toMatchObject({ status: "dead", last_error: "order cancelled before push" });
    expect(esb.calls).toHaveLength(0);
  });

  it("never retries a push the POS accepted when even recording the success fails", async () => {
    await sql`
      CREATE FUNCTION test_fail_job_success() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'connection reset by peer'; END $$;
      CREATE TRIGGER test_fail_job_success BEFORE UPDATE ON integration_jobs
        FOR EACH ROW WHEN (NEW.status = 'succeeded') EXECUTE FUNCTION test_fail_job_success();
    `.execute(db);
    try {
      const orderId = await paidOrder();
      const jobId = (await enqueueOrderPush(db, orderId))!;
      const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
      expect(report.orders).toMatchObject({ succeeded: 0, retry: 0, dead: 1 });
      expect(esb.calls).toHaveLength(1);
      expect(await job(jobId)).toMatchObject({
        status: "dead",
        external_ref: "ESB-1",
        last_error: expect.stringContaining("accepted by POS as ESB-1, recording the success failed"),
      });
      expect(await order(orderId)).toEqual({ status: "sent_to_pos", payment_status: "paid" });
      expect(captured).toHaveLength(1);
      expect((captured[0].error as Error).message).toContain("connection reset by peer");

      // Nothing sends it again: not the next pass, and not queueing it again (settling a bill does).
      expect(await enqueueOrderPush(db, orderId)).toBe(jobId);
      await runPosTick(db, { targetFor, now: new Date(Date.now() + 60 * 60_000) });
      expect(esb.calls).toHaveLength(1);
    } finally {
      await sql`DROP TRIGGER test_fail_job_success ON integration_jobs; DROP FUNCTION test_fail_job_success();`.execute(db);
    }
  });

  it("runs an integration whose config has a key it does not use, and reports the key as a warning", async () => {
    await setConfig({ ...live, rollout_note: "Tebet first" });
    const orderId = await paidOrder();
    await enqueueOrderPush(db, orderId);
    const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(report).toMatchObject({ held: [], errors: [], warnings: [{ integrationId: ids.integration, message: 'config key "rollout_note" is not used and was ignored' }] });
    expect(report.orders.succeeded).toBe(1);
    expect(await storePosPanel(db, ids.merchant, ids.store, env)).toMatchObject({ mode: "live", configError: null, ignoredConfigKeys: ["rollout_note"] });

    await setConfig({ ...live, Mode: "fixture" });
    const held = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(held.held).toEqual([]);
    await enqueueOrderPush(db, await paidOrder());
    expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) })).errors[0].message).toContain("looks like a misspelled");
  });

  it("sends an order once when two ticks run at the same time", async () => {
    const orderId = await paidOrder();
    await enqueueOrderPush(db, orderId);
    const now = new Date(Date.now() + 1);
    const [a, b] = await Promise.all([runPosTick(db, { targetFor, now }), runPosTick(db, { targetFor, now })]);
    expect(a.orders.succeeded + b.orders.succeeded).toBe(1);
    expect(esb.calls).toHaveLength(1);
  });

  it("builds the store's POS menu from the database with store prices and nested choices", async () => {
    const [pizza] = await loadPosMenu(db, ids.merchant, ids.store);
    expect(pizza).toMatchObject({
      id: ids.pizza,
      basePrice: 110000,
      groups: [{ name: "Minuman", minSelect: 1, options: [{ id: ids.option, priceDelta: 5000, dish: { id: ids.cola, groups: [{ name: "Ukuran" }] } }] }],
    });
    expect(await loadPosMenu(db, ids.otherMerchant, ids.store)).toEqual([]);
  });

  it("leaves a dish the store marked unavailable out of the POS menu", async () => {
    await db.updateTable("store_dish_prices").set({ is_available: false }).where("dish_id", "=", ids.pizza).where("store_id", "=", ids.store).execute();
    try {
      expect(await loadPosMenu(db, ids.merchant, ids.store)).toEqual([]);
      // Unavailable on dine-in only: a takeaway price push still carries it.
      expect((await loadPosMenu(db, ids.merchant, ids.store, "takeaway")).map((dish) => dish.id)).toEqual([ids.pizza]);
    } finally {
      await db.updateTable("store_dish_prices").set({ is_available: true }).where("dish_id", "=", ids.pizza).where("store_id", "=", ids.store).execute();
    }
  });

  it("leaves an add-on the store marked unavailable out of the POS menu, as the guest menu does", async () => {
    await db.insertInto("store_dish_prices").values({ store_id: ids.store, dish_id: ids.cola, channel: "dine_in", is_available: false }).execute();
    try {
      const [pizza] = await loadPosMenu(db, ids.merchant, ids.store);
      expect(pizza.groups).toMatchObject([{ name: "Minuman", options: [] }]);
      // Switched off for dine-in only: a takeaway price push still offers it.
      const [takeaway] = await loadPosMenu(db, ids.merchant, ids.store, "takeaway");
      expect(takeaway.groups[0].options.map((option) => option.id)).toEqual([ids.option]);
    } finally {
      await db.deleteFrom("store_dish_prices").where("store_id", "=", ids.store).where("dish_id", "=", ids.cola).execute();
    }
  });

  it("prices the POS menu from the integration's price channel and warns when the store does not offer it", async () => {
    await db.insertInto("store_dish_prices").values({ store_id: ids.store, dish_id: ids.pizza, channel: "takeaway", price: 115000 }).execute();
    await db
      .insertInto("store_channels")
      .values([
        { store_id: ids.store, channel: "dine_in", is_enabled: false },
        { store_id: ids.store, channel: "takeaway", is_enabled: true },
      ])
      .execute();
    try {
      // Default: dine-in prices, which this takeaway-only store does not sell at.
      expect(await storePosPanel(db, ids.merchant, ids.store, env)).toMatchObject({ configError: null, priceChannel: "dine_in", priceChannelEnabled: false });

      await setConfig({ ...live, price_channel: "takeaway" });
      expect(await storePosPanel(db, ids.merchant, ids.store, env)).toMatchObject({ priceChannel: "takeaway", priceChannelEnabled: true });
      await enqueueMenuPush(db, actor(), ids.store);
      expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) })).menus.succeeded).toBe(1);
      expect(esb.calls[0].body).toMatchObject({ menus: [{ menuCode: "P01", price: 115000 }] });
    } finally {
      await db.deleteFrom("store_channels").where("store_id", "=", ids.store).execute();
      await db.deleteFrom("store_dish_prices").where("store_id", "=", ids.store).where("channel", "=", "takeaway").execute();
    }
  });

  // Hermes on #533: "Jual di cabang ini" changes what the branch's POS menu holds, so it queues a push.
  it("queues a menu push for the branch when it sells an item again", async () => {
    const { sellDishAtStore } = await import("@/server/menu/not-sold");
    const waitingPushes = () =>
      db
        .selectFrom("integration_jobs")
        .select("id")
        .where("action", "=", PUSH_MENU)
        .where("entity_id", "=", ids.store)
        .where("status", "in", ["queued", "failed"])
        .execute();
    await db.updateTable("integration_jobs").set({ status: "dead", last_error: "reset" }).where("action", "=", PUSH_MENU).where("status", "in", ["queued", "failed"]).execute();
    await db.insertInto("store_dish_not_sold").values({ store_id: ids.store, dish_id: ids.pizza }).execute();
    try {
      expect((await loadPosMenu(db, ids.merchant, ids.store)).find((d) => d.id === ids.pizza)).toBeUndefined();
      expect(await sellDishAtStore(db, actor(), ids.pizza, ids.store)).toEqual({ changed: true, menuPush: "queued" });
      expect(await waitingPushes()).toHaveLength(1);
      expect((await loadPosMenu(db, ids.merchant, ids.store)).find((d) => d.id === ids.pizza)).toBeDefined();
      // A second tap changes nothing and queues nothing more.
      expect(await sellDishAtStore(db, actor(), ids.pizza, ids.store)).toEqual({ changed: false, menuPush: null });
      expect(await waitingPushes()).toHaveLength(1);
      // Hermes on #533: the sale is already committed when the push is queued, so a push that cannot be
      // queued (the branch left the account in between) is reported, never thrown into a crash page.
      const { queueMenuPushAfterSale } = await import("@/server/menu/not-sold");
      await expect(queueMenuPushAfterSale(db, { merchantId: ids.otherMerchant, membershipId: null }, ids.store)).resolves.toBe("failed");
      await expect(queueMenuPushAfterSale(db, actor(), ids.store)).resolves.toBe("queued");
    } finally {
      await db.deleteFrom("store_dish_not_sold").where("store_id", "=", ids.store).execute();
      await db.updateTable("integration_jobs").set({ status: "dead", last_error: "reset" }).where("action", "=", PUSH_MENU).where("status", "in", ["queued", "failed"]).execute();
    }
  });

  it("keeps one queued menu push per store and sends the flattened menu", async () => {
    const first = (await enqueueMenuPush(db, actor(), ids.store))!;
    expect(await enqueueMenuPush(db, actor(), ids.store)).toBe(first);
    const queued = await db
      .selectFrom("integration_jobs")
      .select("id")
      .where("action", "=", PUSH_MENU)
      .where("status", "in", ["queued", "failed"])
      .execute();
    expect(queued).toHaveLength(1);

    const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(report.menus).toMatchObject({ succeeded: 1 });
    expect(esb.calls).toHaveLength(1);
    expect(esb.calls[0]).toMatchObject({
      url: "https://oms.example.test/oms/menu",
      body: {
        branchCode: "NOSTRO-TEBET",
        menus: [
          {
            menuCode: "P01",
            price: 110000,
            extraGroups: [
              { name: "Minuman", min: 1, max: 1, extras: [{ menuCode: "C01", name: "Coca Cola", price: 5000 }] },
              { name: "Coca Cola > Ukuran", min: 0, max: 1, extras: [{ menuCode: "C02", name: "Big", price: 3000 }] },
            ],
          },
        ],
      },
    });
    expect(esb.calls[0].headers).not.toHaveProperty("Idempotency-Key");
    const row = await job(first);
    expect(row).toMatchObject({ status: "succeeded", external_ref: "SYNC-1" });
    expect(row.response).toMatchObject({ outcome: { itemCount: 1, warnings: [] } });
    expect(JSON.stringify(row.request)).not.toContain(TOKEN);

    expect((await storePosPanel(db, ids.merchant, ids.store, env))?.latestMenuPush).toMatchObject({ status: "succeeded", itemCount: 1, pushedAt: expect.any(Date) });

    // After a push has gone out, asking again queues a new one.
    const second = (await enqueueMenuPush(db, actor(), ids.store))!;
    expect(second).not.toBe(first);
    const panel = await storePosPanel(db, ids.merchant, ids.store, env);
    expect(panel).toMatchObject({ providerName: "ESB POS", mode: "live", latestMenuPush: { status: "queued" } });
  });

  it("brings a failed menu push forward when staff ask again", async () => {
    const jobId = (await enqueueMenuPush(db, actor(), ids.store))!;
    esb.replies.push(() => Response.json({}, { status: 500 }));
    expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) })).menus.retry).toBe(1);
    expect(await job(jobId)).toMatchObject({ status: "failed", attempts: 1 });

    expect(await enqueueMenuPush(db, actor(), ids.store)).toBe(jobId);
    expect(await job(jobId)).toMatchObject({ status: "queued", attempts: 0, last_error: null });
    expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) })).menus.succeeded).toBe(1);
  });

  it("does not start a store's menu push while another one for it is running", async () => {
    const running = (await enqueueMenuPush(db, actor(), ids.store))!;
    const start = new Date(Date.now() + 1);
    await db
      .updateTable("integration_jobs")
      .set({ status: "running", attempts: 1, lease_expires_at: new Date(start.getTime() + RUN_LEASE_FLOOR_MS) })
      .where("id", "=", running)
      .execute();
    const waiting = (await enqueueMenuPush(db, actor(), ids.store))!;
    expect(waiting).not.toBe(running);

    const adapter = new EsbPosAdapter(new FixtureEsbTransport());
    expect(await runMenuPushJob(db, waiting, adapter, start)).toBe("skipped");
    expect(await job(waiting)).toMatchObject({ status: "queued", attempts: 0 });
    // Once the first one's lease has run out, both may run; the later one goes out after it.
    const later = new Date(start.getTime() + RUN_LEASE_FLOOR_MS + 1);
    expect(await runMenuPushJob(db, waiting, adapter, later)).toBe("succeeded");
  });

  it("keeps at most one menu push waiting behind a running one, and sends the store's menu once after it", async () => {
    const running = (await enqueueMenuPush(db, actor(), ids.store))!;
    const start = new Date(Date.now() + 1);
    await db
      .updateTable("integration_jobs")
      .set({ status: "running", attempts: 1, lease_expires_at: new Date(start.getTime() + RUN_LEASE_FLOOR_MS) })
      .where("id", "=", running)
      .execute();
    const waiting = (await enqueueMenuPush(db, actor(), ids.store))!;
    expect(await enqueueMenuPush(db, actor(), ids.store)).toBe(waiting);
    // The running push then fails and would retry; asking again keeps only the newest waiting one.
    await db.updateTable("integration_jobs").set({ status: "failed", lease_expires_at: null, next_run_at: start }).where("id", "=", running).execute();
    expect(await enqueueMenuPush(db, actor(), ids.store)).toBe(waiting);
    const live = await db
      .selectFrom("integration_jobs")
      .select(["id", "status", "last_error"])
      .where("action", "=", PUSH_MENU)
      .where("entity_id", "=", ids.store)
      .where("id", "in", [running, waiting])
      .orderBy("created_at")
      .execute();
    expect(live).toEqual([
      { id: running, status: "dead", last_error: "superseded by a newer menu push for this store" },
      { id: waiting, status: "queued", last_error: null },
    ]);
    expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) })).menus.succeeded).toBe(1);
    expect(esb.calls).toHaveLength(1);
  });

  it("drops a failed menu push when a newer one for the store is waiting, instead of sending the menu twice", async () => {
    const older = (await enqueueMenuPush(db, actor(), ids.store))!;
    await db.updateTable("integration_jobs").set({ status: "running", attempts: 1, lease_expires_at: new Date(Date.now() + RUN_LEASE_FLOOR_MS) }).where("id", "=", older).execute();
    const newer = (await enqueueMenuPush(db, actor(), ids.store))!;
    // The running push fails after the newer one was queued, without anyone asking again.
    await db.updateTable("integration_jobs").set({ status: "failed", lease_expires_at: null, next_run_at: new Date(Date.now() - 1000) }).where("id", "=", older).execute();
    const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(report.menus).toMatchObject({ succeeded: 1, skipped: 1 });
    expect(esb.calls).toHaveLength(1);
    expect(await job(older)).toMatchObject({ status: "dead", last_error: "superseded by a newer menu push for this store" });
    expect((await job(newer)).status).toBe("succeeded");
  });

  it("fails a menu push for a store with no dish to send instead of reporting an empty menu as sent", async () => {
    const empty = await db.insertInto("stores").values({ merchant_id: ids.merchant, code: "KOSONG", name: "Kosong" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("external_mappings").values({ integration_id: ids.integration, entity_type: "store", entity_id: empty.id, external_code: "NOSTRO-KOSONG" }).execute();
    // Every dish is unavailable at this store on the price channel.
    await db.insertInto("store_dish_prices").values({ store_id: empty.id, dish_id: ids.pizza, channel: "dine_in", is_available: false }).execute();
    const jobId = (await enqueueMenuPush(db, actor(), empty.id))!;
    const report = await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) });
    expect(report.menus).toMatchObject({ dead: 1, succeeded: 0 });
    expect(esb.calls).toHaveLength(0);
    expect((await job(jobId)).last_error).toContain("has no active, available dish");
    expect(captured).toHaveLength(0);
    expect((await storePosPanel(db, ids.merchant, empty.id, env))?.latestMenuPush).toMatchObject({ status: "dead" });
  });

  it("stops a menu push at once when a code is missing, and names it", async () => {
    await db.deleteFrom("external_mappings").where("entity_id", "=", ids.sizeBig).execute();
    try {
      const jobId = (await enqueueMenuPush(db, actor(), ids.store))!;
      expect((await runPosTick(db, { targetFor, now: new Date(Date.now() + 1) })).menus.dead).toBe(1);
      expect((await job(jobId)).last_error).toContain('option "Big"');
      expect(esb.calls).toHaveLength(0);
    } finally {
      await db
        .insertInto("external_mappings")
        .values({ integration_id: ids.integration, entity_type: "customization_option", entity_id: ids.sizeBig, external_code: "C02" })
        .execute();
    }
  });

  it("refuses a menu push for another merchant's store and returns null for a store without a POS", async () => {
    await expect(enqueueMenuPush(db, actor(), ids.otherStore)).rejects.toBeInstanceOf(MenuPushError);
    const plain = await db.insertInto("stores").values({ merchant_id: ids.otherMerchant, code: "Y", name: "Y" }).returning("id").executeTakeFirstOrThrow();
    expect(await enqueueMenuPush(db, { merchantId: ids.otherMerchant, membershipId: null }, plain.id)).toBeNull();
  });

  describe("with ESB switched off (ADR-100)", () => {
    const off = () => vi.stubEnv("ESB_ENABLED", "0");
    afterEach(() => vi.unstubAllEnvs());

    it("queues no order or menu push, and shows no POS panel, so a paid order stays placed and paid", async () => {
      off();
      const orderId = await paidOrder();
      expect(await enqueueOrderPush(db, orderId)).toBeNull();
      expect(await enqueueMenuPush(db, actor(), ids.store)).toBeNull();
      expect(await storePosPanel(db, ids.merchant, ids.store, env)).toBeNull();
      expect(await db.selectFrom("integration_jobs").select("id").where("entity_id", "=", orderId).execute()).toHaveLength(0);
      expect(await order(orderId)).toEqual({ status: "placed", payment_status: "paid" });
    });

    it("takes no queued job in the tick, and runs it once the switch is back on", async () => {
      const orderId = await paidOrder();
      const jobId = (await enqueueOrderPush(db, orderId))!;
      const later = new Date(Date.now() + 1);
      off();
      const report = await runPosTick(db, { targetFor, now: later });
      expect(report.orders).toEqual({ succeeded: 0, retry: 0, dead: 0, skipped: 0 });
      expect(esb.calls).toHaveLength(0);
      expect((await job(jobId)).status).toBe("queued");
      expect((await order(orderId)).status).toBe("placed");

      vi.unstubAllEnvs();
      expect((await runPosTick(db, { targetFor, now: later })).orders.succeeded).toBe(1);
      expect((await order(orderId)).status).toBe("sent_to_pos");
    });
  });
});
