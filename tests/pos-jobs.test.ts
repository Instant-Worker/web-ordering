import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { EsbPosAdapter } from "@/server/pos/esb/adapter";
import { FixtureEsbTransport } from "@/server/pos/esb/fixture-transport";
import { HttpEsbTransport } from "@/server/pos/esb/http-transport";
import { PosError, type PosAdapter, type PosOrderSubmission } from "@/server/pos/types";
import type { EsbTransport } from "@/server/pos/esb/adapter";
import { MAX_ATTEMPTS, RUN_LEASE_FLOOR_MS, duePushJobs, enqueueOrderPush, runLeaseMs, runOrderPushJob } from "@/server/pos/jobs";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("POS order push jobs against PostgreSQL", () => {
  let db: Kysely<DB>;
  const ids = { merchant: "", store: "", integration: "", pizza: "", cola: "", option: "" };
  let orderSeq = 0;

  async function paidOrder(paymentStatus = "paid") {
    const order = await db
      .insertInto("orders")
      .values({
        merchant_id: ids.merchant,
        store_id: ids.store,
        channel: "takeaway",
        business_date: "2026-09-26",
        rounding_mode: "none",
        order_no: `W-${++orderSeq}`,
        subtotal: 125000,
        grand_total: 125000,
        status: "placed",
        payment_status: paymentStatus,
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
  const orderStatus = async (id: string) =>
    (await db.selectFrom("orders").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status;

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
    const [pizza, cola] = await db
      .insertInto("dishes")
      .values([
        { merchant_id: ids.merchant, name: "Pizza Bundle", base_price: 120000 },
        { merchant_id: ids.merchant, name: "Coca Cola", base_price: 15000 },
      ])
      .returning("id")
      .execute();
    ids.pizza = pizza.id;
    ids.cola = cola.id;
    const group = await db
      .insertInto("customization_groups")
      .values({ merchant_id: ids.merchant, parent_dish_id: ids.pizza, name: "Minuman" })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.option = (await db
      .insertInto("customization_options")
      .values({ merchant_id: ids.merchant, group_id: group.id, child_dish_id: ids.cola, price_delta: 5000 })
      .returning("id")
      .executeTakeFirstOrThrow()).id;
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: ids.integration, entity_type: "store", entity_id: ids.store, external_code: "NOSTRO-TEBET" },
        { integration_id: ids.integration, entity_type: "dish", entity_id: ids.pizza, external_code: "P01" },
        { integration_id: ids.integration, entity_type: "customization_option", entity_id: ids.option, external_code: "C01" },
      ])
      .execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("pushes a paid order once and marks it sent_to_pos", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    expect(await enqueueOrderPush(db, orderId)).toBe(jobId);

    const transport = new FixtureEsbTransport();
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport))).toBe("succeeded");
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport))).toBe("skipped");

    expect(await job(jobId)).toMatchObject({ status: "succeeded", attempts: 1, external_ref: "ESB-00001" });
    expect(await orderStatus(orderId)).toBe("sent_to_pos");
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0].body).toMatchObject({ branchCode: "NOSTRO-TEBET", items: [{ menuCode: "P01", extras: [{ menuCode: "C01" }] }] });
  });

  it("sends the order mode and form answers saved on the order in the note", async () => {
    const orderId = await paidOrder();
    await db
      .updateTable("orders")
      .set({
        order_mode_name: "Room Service",
        form_answers: JSON.stringify([{ fieldId: "room", label: "Nomor kamar", value: "1205" }, { fieldId: "bed", label: "Nomor bed", value: "B" }]),
        notes: "Antar ke nurse station",
      })
      .where("id", "=", orderId)
      .execute();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const transport = new FixtureEsbTransport();
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport))).toBe("succeeded");
    expect(transport.requests[0].body).toMatchObject({ notes: "Room Service | Nomor kamar: 1205 | Nomor bed: B | Antar ke nurse station" });
    // Kept on the job row for audit, as sent.
    expect(JSON.stringify((await job(jobId)).request)).toContain("Nomor kamar: 1205");
  });

  it("sends the order's promo discounts with the line each belongs to", async () => {
    const orderId = await paidOrder();
    await db.updateTable("orders").set({ discount_total: 15_000, grand_total: 110_000 }).where("id", "=", orderId).execute();
    const [promo, bill] = await db
      .insertInto("promotions")
      .values([
        { merchant_id: ids.merchant, name: "Pizza 10rb", kind: "dish_discount", type: "amount", value: 10_000 },
        { merchant_id: ids.merchant, name: "Hemat 5rb", kind: "bill_discount", type: "amount", value: 5_000 },
      ])
      .returning("id")
      .execute();
    const pizzaLine = await db.selectFrom("order_items").select("id").where("order_id", "=", orderId).where("depth", "=", 0).executeTakeFirstOrThrow();
    await db
      .insertInto("order_discounts")
      .values([
        { order_id: orderId, promotion_id: bill.id, name: "Hemat 5rb", amount: 5_000, order_item_id: null },
        { order_id: orderId, promotion_id: promo.id, name: "Pizza 10rb", amount: 10_000, order_item_id: pizzaLine.id },
      ])
      .execute();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const transport = new FixtureEsbTransport();
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport))).toBe("succeeded");
    expect(transport.requests[0].body).toMatchObject({
      // The dish promo is in the pizza's price; only the bill discount stays on the order.
      items: [{ menuCode: "P01", price: 110_000 }],
      subtotal: 115_000,
      discount: 5_000,
      grandTotal: 110_000,
      // Dish promos first, then the bill discount, however the rows were stored.
      notes: "Diskon: Pizza 10rb -Rp10.000, Hemat 5rb -Rp5.000",
    });
  });

  it("does not queue an unpaid order", async () => {
    await expect(enqueueOrderPush(db, await paidOrder("pending"))).rejects.toThrow("after payment");
  });

  it("does not send an order that was refunded or expired after it was queued, and leaves the order alone", async () => {
    for (const [change, reason] of [
      [{ payment_status: "refunded" }, "order payment refunded before push"],
      [{ status: "expired" }, "order expired before push"],
      [{ status: "cancelled", payment_status: "unpaid" }, "order cancelled before push"],
    ] as const) {
      const orderId = await paidOrder();
      const jobId = (await enqueueOrderPush(db, orderId))!;
      await db.updateTable("orders").set(change).where("id", "=", orderId).execute();
      const before = await db.selectFrom("orders").select(["status", "payment_status"]).where("id", "=", orderId).executeTakeFirstOrThrow();
      const transport = new FixtureEsbTransport();

      expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("skipped");
      expect(transport.requests).toHaveLength(0);
      expect(await job(jobId)).toMatchObject({ status: "dead", attempts: 1, last_error: reason, lease_expires_at: null, external_ref: null });
      expect(await db.selectFrom("orders").select(["status", "payment_status"]).where("id", "=", orderId).executeTakeFirstOrThrow()).toEqual(before);
      expect(await duePushJobs(db, new Date(Date.now() + 60 * 60_000), 100)).not.toContain(jobId);
    }
  });

  it("still sends an order that was partly refunded before its push ran: it is still a sale", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    await db.updateTable("orders").set({ payment_status: "partially_refunded" }).where("id", "=", orderId).execute();
    const transport = new FixtureEsbTransport();
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("succeeded");
    expect(transport.requests).toHaveLength(1);
    expect(await enqueueOrderPush(db, await paidOrder("partially_refunded"))).toEqual(expect.any(String));
  });

  it("revives a push that was stopped while its order was not pushable, once it is queued again", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    await db.updateTable("orders").set({ payment_status: "pending" }).where("id", "=", orderId).execute();
    const transport = new FixtureEsbTransport();
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("skipped");
    expect(await job(jobId)).toMatchObject({ status: "dead", last_error: "order payment pending before push" });

    // Paid after all: queueing it again (as settling does) brings the same job back.
    await db.updateTable("orders").set({ payment_status: "paid" }).where("id", "=", orderId).execute();
    expect(await db.transaction().execute((trx) => enqueueOrderPush(trx, orderId))).toBe(jobId);
    expect(await job(jobId)).toMatchObject({ status: "queued", attempts: 0, last_error: null });
    expect(await enqueueOrderPush(db, orderId)).toBe(jobId);
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("succeeded");
    expect(transport.requests).toHaveLength(1);
    expect(await db.selectFrom("integration_jobs").select("id").where("entity_id", "=", orderId).execute()).toHaveLength(1);
  });

  it("does not send an order whose every item was voided, and revives it only once it has items again", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const user = await db.insertInto("users").values({ email: "kasir-void@nostro.test", full_name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: ids.merchant, name: "Kasir void" }).returning("id").executeTakeFirstOrThrow();
    const cashier = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: ids.merchant, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db.updateTable("order_items").set({ voided_at: new Date(), voided_by: cashier.id, void_reason: "habis" }).where("order_id", "=", orderId).execute();
    const transport = new FixtureEsbTransport();
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("skipped");
    expect(transport.requests).toHaveLength(0);
    expect(await job(jobId)).toMatchObject({ status: "dead", last_error: "order has no items before push" });
    expect(await orderStatus(orderId)).toBe("placed");

    // Queued again with still nothing on it: stays stopped.
    expect(await enqueueOrderPush(db, orderId)).toBe(jobId);
    expect((await job(jobId)).status).toBe("dead");
    // A new item on the order: the same job is revived and sent.
    await db
      .insertInto("order_items")
      .values({ order_id: orderId, dish_id: ids.pizza, name_snapshot: "Pizza Bundle", unit_price: 120000, qty: 1, line_total: 120000 })
      .execute();
    expect(await enqueueOrderPush(db, orderId)).toBe(jobId);
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("succeeded");
    expect(transport.requests).toHaveLength(1);
  });

  it("does not revive a push that failed at the POS; it queues a new one", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    await db.updateTable("integration_jobs").set({ status: "dead", last_error: "ESB replied 400 to POST /oms/orders" }).where("id", "=", jobId).execute();
    const next = await enqueueOrderPush(db, orderId);
    expect(next).not.toBe(jobId);
    expect((await job(jobId)).status).toBe("dead");
  });

  it("never sends an order of another store through a store's own integration", async () => {
    const otherStore = await db.insertInto("stores").values({ merchant_id: ids.merchant, code: "KEMANG", name: "Kemang" }).returning("id").executeTakeFirstOrThrow();
    const storeIntegration = await db
      .insertInto("integrations")
      .values({ merchant_id: ids.merchant, store_id: otherStore.id, provider_code: "esb" })
      .returning("id")
      .executeTakeFirstOrThrow();
    try {
      const orderId = await paidOrder();
      const stray = await db
        .insertInto("integration_jobs")
        .values({ integration_id: storeIntegration.id, entity_type: "order", entity_id: orderId, action: "push_order" })
        .returning("id")
        .executeTakeFirstOrThrow();
      const transport = new FixtureEsbTransport();
      expect(await runOrderPushJob(db, stray.id, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("skipped");
      expect(transport.requests).toHaveLength(0);
      expect(await job(stray.id)).toMatchObject({ status: "dead", last_error: expect.stringContaining("is not covered by integration") });
      expect(await orderStatus(orderId)).toBe("placed");
    } finally {
      await db.updateTable("integrations").set({ status: "paused" }).where("id", "=", storeIntegration.id).execute();
    }
  });

  it("still sends an order the kitchen completed before its push ran, and leaves it completed", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    await db.updateTable("orders").set({ status: "completed" }).where("id", "=", orderId).execute();
    const transport = new FixtureEsbTransport();
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("succeeded");
    expect(transport.requests).toHaveLength(1);
    expect(await orderStatus(orderId)).toBe("completed");
  });

  it("never sends another merchant's order through this integration", async () => {
    const other = await db.insertInto("merchants").values({ name: "Other", slug: "other-jobs" }).returning("id").executeTakeFirstOrThrow();
    const otherIntegration = await db.insertInto("integrations").values({ merchant_id: other.id, provider_code: "esb" }).returning("id").executeTakeFirstOrThrow();
    const orderId = await paidOrder();
    // A job row that points one merchant's integration at another merchant's order.
    const stray = await db
      .insertInto("integration_jobs")
      .values({ integration_id: otherIntegration.id, entity_type: "order", entity_id: orderId, action: "push_order" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const transport = new FixtureEsbTransport();
    expect(await runOrderPushJob(db, stray.id, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("skipped");
    expect(transport.requests).toHaveLength(0);
    expect((await job(stray.id)).last_error).toContain("is not covered by integration");
    await db.updateTable("integrations").set({ status: "paused" }).where("id", "=", otherIntegration.id).execute();
  });

  it("retries with backoff, then gives up and marks the order pos_failed without touching payment", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const transport = new FixtureEsbTransport().failNext(...Array.from({ length: MAX_ATTEMPTS }, () => ({ status: 503, body: null })));
    const adapter = new EsbPosAdapter(transport);

    // The job was queued at the database's now(), which carries microseconds; a JS Date made in the same
    // millisecond can read as earlier and find the job not yet due.
    let now = new Date(Date.now() + 1);
    expect(await runOrderPushJob(db, jobId, adapter, now)).toBe("retry");
    expect(await runOrderPushJob(db, jobId, adapter, now)).toBe("skipped"); // not due yet
    expect(await duePushJobs(db, now)).not.toContain(jobId);

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      // `next_run_at` is written by the database and carries microseconds, while reading it back into
      // a JS Date keeps milliseconds only — which can land just BEFORE the stored instant and make a
      // due job look not yet due (a coin flip that failed this suite about a third of the runs). Step
      // one millisecond past the stored value and ask the scheduler's real question.
      now = new Date(new Date((await job(jobId)).next_run_at).getTime() + 1);
      expect(await runOrderPushJob(db, jobId, adapter, now)).toBe(attempt < MAX_ATTEMPTS ? "retry" : "dead");
    }

    expect(await job(jobId)).toMatchObject({ status: "dead", attempts: MAX_ATTEMPTS, last_error: "ESB replied 503 to POST /oms/orders" });
    const order = await db.selectFrom("orders").select(["status", "payment_status"]).where("id", "=", orderId).executeTakeFirstOrThrow();
    expect(order).toEqual({ status: "pos_failed", payment_status: "paid" });
  });

  it("fails at once when a dish has no ESB code, and succeeds after staff add it", async () => {
    const orderId = await paidOrder();
    await db.deleteFrom("external_mappings").where("entity_type", "=", "dish").execute();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const adapter = new EsbPosAdapter(new FixtureEsbTransport());

    expect(await runOrderPushJob(db, jobId, adapter)).toBe("dead");
    expect((await job(jobId)).last_error).toContain('dish "Pizza Bundle"');
    expect(await orderStatus(orderId)).toBe("pos_failed");

    await db
      .insertInto("external_mappings")
      .values({ integration_id: ids.integration, entity_type: "dish", entity_id: ids.pizza, external_code: "P01" })
      .execute();
    const retryJob = (await enqueueOrderPush(db, orderId))!;
    expect(retryJob).not.toBe(jobId);
    expect(await runOrderPushJob(db, retryJob, adapter)).toBe("succeeded");
    expect(await orderStatus(orderId)).toBe("sent_to_pos");
  });

  it("never sends an order the POS already has again, even when a settled bill queues it once more", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(new FixtureEsbTransport()), new Date(Date.now() + 1))).toBe("succeeded");
    expect(await enqueueOrderPush(db, orderId)).toBe(jobId);
    expect(await db.selectFrom("integration_jobs").select("id").where("entity_id", "=", orderId).execute()).toHaveLength(1);
  });

  it("fails a push the transport aborts for taking too long, so it is retried instead of holding its lease", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const signals: AbortSignal[] = [];
    // A POS that would answer after the transport has given up; like fetch, it stops on abort.
    const slow = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        signals.push(init!.signal!);
        const timer = setTimeout(() => resolve(Response.json({ orderId: "ESB-LATE" }, { status: 201 })), 2_000);
        init!.signal!.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("aborted", "AbortError"));
        });
      })) as typeof fetch;
    const transport = new HttpEsbTransport(
      { baseUrl: "https://oms.example.test", token: "esb-jobs-token-71c2", authHeader: "Authorization", authScheme: "Bearer", idempotencyHeader: "Idempotency-Key", timeoutMs: 50 },
      slow,
    );
    expect(await runOrderPushJob(db, jobId, new EsbPosAdapter(transport), new Date(Date.now() + 1))).toBe("retry");
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);
    expect(await job(jobId)).toMatchObject({ status: "failed", attempts: 1, lease_expires_at: null, last_error: expect.stringContaining("no reply within 0.05 s") });
  });

  it("keeps one live job when two workers queue the same order at once", async () => {
    const orderId = await paidOrder();
    const [a, b] = await Promise.all([enqueueOrderPush(db, orderId), enqueueOrderPush(db, orderId)]);
    expect(a).toBe(b);
    const live = await db.selectFrom("integration_jobs").select("id").where("entity_id", "=", orderId).where("status", "!=", "dead").execute();
    expect(live).toHaveLength(1);
  });

  it("lets a job marked dead as a duplicate mid-push finish without clashing with the live one", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const inner = new EsbPosAdapter(new FixtureEsbTransport());
    // What migration 0021's dedupe does to a claimed job while its worker is still pushing.
    const adapter: PosAdapter = Object.assign(Object.create(inner) as PosAdapter, {
      async submitOrder(input: PosOrderSubmission) {
        await db.updateTable("integration_jobs").set({ status: "dead", last_error: "duplicate" }).where("id", "=", jobId).execute();
        await db
          .insertInto("integration_jobs")
          .values({ integration_id: ids.integration, entity_type: "order", entity_id: orderId, action: "push_order", status: "succeeded" })
          .execute();
        return inner.submitOrder(input);
      },
    });
    expect(await runOrderPushJob(db, jobId, adapter)).toBe("skipped");
    expect(await job(jobId)).toMatchObject({ status: "dead", last_error: "duplicate" });
    expect(await orderStatus(orderId)).toBe("sent_to_pos");
  });

  it("leaves the order to the live job when a duplicate marked dead mid-push fails", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const inner = new EsbPosAdapter(new FixtureEsbTransport());
    const adapter: PosAdapter = Object.assign(Object.create(inner) as PosAdapter, {
      async submitOrder(): Promise<never> {
        await db.updateTable("integration_jobs").set({ status: "dead", last_error: "duplicate" }).where("id", "=", jobId).execute();
        await db
          .insertInto("integration_jobs")
          .values({ integration_id: ids.integration, entity_type: "order", entity_id: orderId, action: "push_order" })
          .execute();
        throw new PosError("rejected", false);
      },
    });
    expect(await runOrderPushJob(db, jobId, adapter)).toBe("skipped");
    expect(await job(jobId)).toMatchObject({ status: "dead", last_error: "duplicate" });
    expect(await orderStatus(orderId)).toBe("placed");
  });

  it("leases a claimed push for three times its transport timeout (at least a minute), then lets another worker take it", async () => {
    const leaseOf = async (timeoutMs: number | undefined) => {
      const orderId = await paidOrder();
      const jobId = (await enqueueOrderPush(db, orderId))!;
      const start = new Date(Date.now() + 1);
      let entered!: () => void;
      const inSend = new Promise<void>((resolve) => (entered = resolve));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      // A worker that is still sending (or died while sending): the job stays claimed.
      const transport: EsbTransport = {
        timeoutMs,
        async send() {
          entered();
          await gate;
          return { status: 201, body: { orderId: `ESB-${jobId}` } };
        },
      };
      const push = runOrderPushJob(db, jobId, new EsbPosAdapter(transport), start);
      await inSend;
      const claimed = await job(jobId);
      const lease = new Date(claimed.lease_expires_at!).getTime() - start.getTime();
      // Not taken again before the lease runs out, taken once it has.
      expect(await duePushJobs(db, new Date(start.getTime() + lease - 1), 100)).not.toContain(jobId);
      expect(await duePushJobs(db, new Date(start.getTime() + lease + 1), 100)).toContain(jobId);
      release();
      await push;
      return lease;
    };
    expect(await leaseOf(40_000)).toBe(120_000);
    expect(await leaseOf(30_000)).toBe(90_000);
    // The fixture answers at once and declares no timeout: the floor.
    expect(await leaseOf(undefined)).toBe(RUN_LEASE_FLOOR_MS);
    expect(runLeaseMs(new EsbPosAdapter(new FixtureEsbTransport()))).toBe(60_000);
  });

  it("takes over a job whose worker died mid-push once its lease runs out", async () => {
    const orderId = await paidOrder();
    const jobId = (await enqueueOrderPush(db, orderId))!;
    const start = new Date(Date.now() + 1);
    // A worker claims the job and dies before recording the outcome.
    await db.updateTable("integration_jobs").set({ status: "running", attempts: 1, lease_expires_at: new Date(start.getTime() + RUN_LEASE_FLOOR_MS) }).where("id", "=", jobId).execute();
    const adapter = new EsbPosAdapter(new FixtureEsbTransport());
    expect(await runOrderPushJob(db, jobId, adapter, start)).toBe("skipped");
    const later = new Date(start.getTime() + RUN_LEASE_FLOOR_MS + 1);
    expect(await duePushJobs(db, later, 100)).toContain(jobId);
    expect(await runOrderPushJob(db, jobId, adapter, later)).toBe("succeeded");
    expect(await job(jobId)).toMatchObject({ status: "succeeded", attempts: 2 });
  });
});
