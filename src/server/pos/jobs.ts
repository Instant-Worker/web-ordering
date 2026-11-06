// ESB: dihapus permanen nanti
import { sql, type ExpressionBuilder, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { readFormAnswers } from "@/lib/ordering/forms";
import { flattenOrderItems, type OrderItemNode } from "./flatten";
import { redact } from "./redact";
import { esbDisabled } from "./esb-switch";
import { PosError, PosMappingError, emptyMappings, type PosAdapter, type PosMappings, type PosOrderReceipt, type SendAs } from "./types";
import { captureServerError, systemActor, trackServer } from "@/server/telemetry/posthog";

/*
 * Pushing an order to the POS goes through one `integration_jobs` row per order (ARCHITECTURE.md).
 * The order id is the idempotency key, so a retry after a lost response returns the same POS order.
 * A failure that can pass on retry is retried with backoff; after MAX_ATTEMPTS, or on a failure no
 * retry can fix (missing POS code, a 4xx), the job is dead and the order becomes `pos_failed`.
 * Payment is never touched here: a paid order stays paid (CLAUDE.md, ordering rules). An order that
 * was cancelled, expired or refunded after it was queued is not sent: its job ends `dead` with the
 * reason and the order is left as it is.
 */

export const MAX_ATTEMPTS = 8;
const PUSH_ORDER = "push_order";

/**
 * Payment states that allow the kitchen to start: paid, paid by an aggregator, open bill, pay at
 * counter, and partly refunded (still a sale: some of it was paid for and kept). A full refund is not.
 * The POS is stricter (POS_PAID).
 */
export const PUSHABLE_PAYMENT = ["paid", "paid_by_partner", "on_bill", "pay_at_counter", "partially_refunded"];

/**
 * Payment states that let an order go to ESB: paid in full (owner, 20 Okt 2026, CLAUDE.md: "harus lunas
 * baru kirim"). An online payment is paid once it reaches the finality policy (payments/online.ts); an
 * order paid at the counter or on a table bill once Counter records full payment (`settle`, which
 * queues the push). A part payment leaves it owed, so it waits.
 */
export const POS_PAID = ["paid", "paid_by_partner", "partially_refunded"];

/** Still owed at the till: Counter's full payment queues the push (counter/payments.ts `settle`). */
const OWED_AT_TILL = ["pay_at_counter", "on_bill"];

/**
 * Paid in full for the POS: a paid state, or an order owed at the till with nothing to pay (Rp0, when
 * placed or after a comp). No payment can settle an Rp0 order, at the counter or on a table bill (the
 * till refuses a payment on a bill that owes nothing), so it goes as it is (review 5589574096 of #536).
 */
function posPaid(order: { payment_status: string; grand_total?: string | number | bigint | null }): boolean {
  if (POS_PAID.includes(order.payment_status)) return true;
  return OWED_AT_TILL.includes(order.payment_status) && order.grand_total !== undefined && order.grand_total !== null && Number(order.grand_total) === 0;
}

/**
 * Order states that are still a sale the POS should have. Counter can move an order on (the kitchen
 * marks it preparing or ready, settling a served bill completes it) before its push has run, so
 * those still go; a cancelled, expired or refunded order, or one not yet placed, never does.
 */
export const PUSHABLE_ORDER_STATUS = ["placed", "sent_to_pos", "pos_failed", "preparing", "ready", "completed"];

/** Why an order must not go to the POS now, or null when it may. Checked when queued and again just before sending. */
export function pushBlocker(order: {
  status: string;
  payment_status: string;
  grand_total?: string | number | bigint | null;
  is_test?: boolean;
  kitchen_awaits_payment?: boolean;
}): string | null {
  // A test order (ADR-058) never reaches the POS; checked first, whatever its status says.
  if (order.is_test) return "test order is never pushed";
  // A guest order paid at the counter goes once Counter has it paid in full (R-ORD-5-04, #442).
  if (order.kitchen_awaits_payment) return `order awaits payment at the counter${BLOCKED}`;
  if (!PUSHABLE_ORDER_STATUS.includes(order.status)) return `order ${order.status}${BLOCKED}`;
  if (!posPaid(order)) return `order payment ${order.payment_status}${BLOCKED}`;
  return null;
}

/** Ends the `last_error` of a job stopped by `pushBlocker`, so queueing the order again can revive it. */
const BLOCKED = " before push";

/** Why a push of an order whose every item was voided is stopped. */
export const NO_ITEMS = `order has no items${BLOCKED}`;

/** 30 s, 1 min, 2 min ... capped at 30 min. */
export const backoffMs = (attempts: number): number => Math.min(30_000 * 2 ** Math.max(attempts - 1, 0), 30 * 60_000);

export async function loadPosMappings(db: Kysely<DB>, integrationId: string): Promise<PosMappings> {
  const rows = await db
    .selectFrom("external_mappings")
    .select(["entity_type", "entity_id", "external_code", "send_as"])
    .where("integration_id", "=", integrationId)
    .where("entity_type", "in", ["dish", "customization_option", "store"])
    .execute();
  const mappings = emptyMappings();
  for (const row of rows) {
    // Sending a deep customization as its own POS line is not built yet. Both the menu and the order
    // flatten treat it as an extra, so the POS receives the same code in both.
    const sendAs = row.send_as === "item" ? "extra" : (row.send_as as SendAs | null);
    const mapping = { code: row.external_code, sendAs };
    if (row.entity_type === "dish") mappings.dishes.set(row.entity_id, mapping);
    else if (row.entity_type === "customization_option") mappings.options.set(row.entity_id, mapping);
    else mappings.stores.set(row.entity_id, mapping);
  }
  return mappings;
}

/** The active POS integration for a store: its own, else the merchant-wide one. Null = no POS. */
export async function findPosIntegration(db: Kysely<DB>, merchantId: string, storeId: string) {
  // ESB: dihapus permanen nanti (ADR-100). Switched off, no store has a POS: nothing is queued.
  if (esbDisabled()) return undefined;
  return db
    .selectFrom("integrations as i")
    .innerJoin("integration_providers as p", "p.code", "i.provider_code")
    .select(["i.id", "i.provider_code", "p.capabilities"])
    .where("i.merchant_id", "=", merchantId)
    .where("p.category", "=", "pos")
    .where("i.status", "=", "active")
    .where((eb) => eb.or([eb("i.store_id", "=", storeId), eb("i.store_id", "is", null)]))
    .orderBy("i.store_id", (ob) => ob.asc().nullsLast())
    .executeTakeFirst();
}

/**
 * Queues the POS push for an order and returns the job id, or null when the store has no POS or the
 * order is a test order.
 * Calling it again for the same order returns the existing live job.
 */
export async function enqueueOrderPush(db: Kysely<DB>, orderId: string): Promise<string | null> {
  const order = await db
    .selectFrom("orders")
    .select(["id", "merchant_id", "store_id", "payment_status", "grand_total", "status", "kitchen_release_at", "is_test", "kitchen_awaits_payment"])
    .where("id", "=", orderId)
    .executeTakeFirstOrThrow();
  // A test order (ADR-058) never goes to the POS: no job, as for a store without one.
  if (order.is_test) return null;
  // A guest order waiting for its payment at the counter (#442): no job yet; the settle queues it.
  if (order.kitchen_awaits_payment) return null;
  // A scheduled order goes to the POS with its kitchen ticket, shortly before pickup (ADR-043): its job
  // is queued now, due then. Payment finality is unchanged: an unpaid paid-first order is refused above.
  // A release time already past is simply due at once.
  const runAt = order.kitchen_release_at ?? sql<Date>`now()`;
  // Owed at the till (a cashier's order, a table bill): no job yet; Counter's full payment queues it.
  if (!posPaid(order) && OWED_AT_TILL.includes(order.payment_status)) return null;
  // The job checks the order again (status and payment) just before it sends (runOrderPushJob).
  if (!posPaid(order)) {
    throw new PosError(`order ${orderId} is ${order.payment_status}; it goes to the POS after payment`, false);
  }
  const integration = await findPosIntegration(db, order.merchant_id, order.store_id);
  if (!integration) return null;

  // A succeeded job counts as live on purpose: settling a table bill queues every order on it again,
  // and an order the POS already has must not be sent twice. Re-sending an edited order will be its
  // own action, not another push_order. A dead job with a POS order id counts too: the POS accepted
  // it and only recording that failed.
  const existing = await db
    .selectFrom("integration_jobs")
    .select("id")
    .where("integration_id", "=", integration.id)
    .where("entity_type", "=", "order")
    .where("entity_id", "=", orderId)
    .where("action", "=", PUSH_ORDER)
    .where((eb) => eb.or([eb("status", "!=", "dead"), eb("external_ref", "is not", null)]))
    .executeTakeFirst();
  if (existing) return existing.id;

  // A push stopped because the order was not pushable when it ran (pushBlocker) is revived, so the
  // order's push history stays on one job. Any other dead job (it failed at the POS) stays dead and a
  // new one is queued.
  const blocked = await db
    .selectFrom("integration_jobs")
    .select("id")
    .where("integration_id", "=", integration.id)
    .where("entity_type", "=", "order")
    .where("entity_id", "=", orderId)
    .where("action", "=", PUSH_ORDER)
    .where("status", "=", "dead")
    .where("last_error", "like", `%${BLOCKED}`)
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  // An order with every item voided stays stopped until it has items again.
  const hasItems = async () =>
    Boolean(
      await db
        .selectFrom("order_items")
        .select("id")
        .where("order_id", "=", orderId)
        .where("parent_order_item_id", "is", null)
        .where("voided_at", "is", null)
        .executeTakeFirst(),
    );
  if (blocked && !(await hasItems())) return blocked.id;
  if (blocked) {
    // Callers often run inside their own transaction (placing an order, settling a bill); a savepoint
    // keeps a lost race on the unique index from aborting it.
    if (db.isTransaction) await sql`savepoint revive_push`.execute(db);
    try {
      const revived = await db
        .updateTable("integration_jobs")
        .set({ status: "queued", attempts: 0, next_run_at: runAt, last_error: null, lease_expires_at: null })
        .where("id", "=", blocked.id)
        .where("status", "=", "dead")
        .returning("id")
        .executeTakeFirst();
      if (db.isTransaction) await sql`release savepoint revive_push`.execute(db);
      if (revived) return revived.id;
    } catch (error) {
      if (db.isTransaction) await sql`rollback to savepoint revive_push`.execute(db);
      // A parallel call queued a live job first (unique index, migration 0021); return that one below.
      if ((error as { code?: string }).code !== "23505") throw error;
    }
  }

  // A parallel call may queue it first. The unique index on live order pushes (migration 0021) keeps
  // one and this returns the winner.
  const job = await db
    .insertInto("integration_jobs")
    .values({ integration_id: integration.id, entity_type: "order", entity_id: orderId, action: PUSH_ORDER, next_run_at: runAt })
    .onConflict((oc) => oc.doNothing())
    .returning("id")
    .executeTakeFirst();
  if (job) return job.id;
  const winner = await db
    .selectFrom("integration_jobs")
    .select("id")
    .where("integration_id", "=", integration.id)
    .where("entity_type", "=", "order")
    .where("entity_id", "=", orderId)
    .where("action", "=", PUSH_ORDER)
    .where("status", "!=", "dead")
    .executeTakeFirstOrThrow();
  return winner.id;
}

async function loadSubmission(db: Kysely<DB>, orderId: string, mappings: PosMappings) {
  const order = await db
    .selectFrom("orders as o")
    .leftJoin("dining_tables as t", "t.id", "o.table_id")
    .selectAll("o")
    .select("t.code as table_code")
    .where("o.id", "=", orderId)
    .executeTakeFirstOrThrow();
  const rows = await db
    .selectFrom("order_items")
    .selectAll()
    .where("order_id", "=", orderId)
    .where("voided_at", "is", null)
    .orderBy("depth")
    .orderBy("sort_order")
    .execute();
  const discountRows = await db
    .selectFrom("order_discounts")
    .select(["promotion_id", "name", "amount", "order_item_id"])
    .where("order_id", "=", orderId)
    // Dish promos before the bill discount, so ESB gets the same order on every retry.
    .orderBy(sql`order_item_id is null`)
    .orderBy("name")
    .orderBy("id")
    .execute();
  // A discount on a voided line went with it when the order was priced again.
  const live = new Set(rows.map((row) => row.id));
  const discounts = discountRows
    .filter((row) => row.order_item_id === null || live.has(row.order_item_id))
    .map((row) => ({ promotionId: row.promotion_id, name: row.name, amount: Number(row.amount), lineRef: row.order_item_id }));

  const nodes = new Map<string, OrderItemNode>();
  const roots: OrderItemNode[] = [];
  for (const row of rows) {
    const node: OrderItemNode = {
      id: row.id,
      dishId: row.dish_id,
      customizationOptionId: row.customization_option_id,
      name: row.name_snapshot,
      qty: row.qty,
      unitPrice: Number(row.unit_price),
      lineTotal: Number(row.line_total),
      note: row.note,
      children: [],
    };
    nodes.set(row.id, node);
    if (row.parent_order_item_id) nodes.get(row.parent_order_item_id)?.children.push(node);
    else roots.push(node);
  }

  const storeCode = mappings.stores.get(order.store_id)?.code;
  const lines = (() => {
    try {
      return flattenOrderItems(roots, mappings);
    } catch (error) {
      if (error instanceof PosMappingError && !storeCode) throw new PosMappingError([`store (${order.store_id})`, ...error.missing]);
      throw error;
    }
  })();
  if (!storeCode) throw new PosMappingError([`store (${order.store_id})`]);

  return {
    orderId: order.id,
    orderNo: order.order_no,
    queueNumber: order.queue_number,
    storeCode,
    channel: order.channel,
    tableCode: order.table_code,
    customerName: order.customer_name,
    note: order.notes,
    orderMode: order.order_mode_name,
    formAnswers: readFormAnswers(order.form_answers).map(({ label, value }) => ({ label, value })),
    lines,
    subtotal: Number(order.subtotal),
    discountTotal: Number(order.discount_total),
    discounts,
    chargeTotal: Number(order.charge_total),
    roundingAmount: Number(order.rounding_amount),
    grandTotal: Number(order.grand_total),
    paymentStatus: order.payment_status,
    placedAt: new Date(order.placed_at).toISOString(),
  };
}

async function setOrderStatus(db: Kysely<DB>, orderId: string, from: string[], to: string, note: string) {
  const current = await db.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow();
  if (!from.includes(current.status)) return;
  const updated = await db
    .updateTable("orders")
    .set({ status: to })
    .where("id", "=", orderId)
    .where("status", "=", current.status)
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows) > 0) {
    await db
      .insertInto("order_status_history")
      .values({ order_id: orderId, from_status: current.status, to_status: to, actor_type: "pos", note })
      .execute();
  }
}

export type JobOutcome = "succeeded" | "retry" | "dead" | "skipped";

/**
 * What a job row keeps of its run: our provider-neutral payload and outcome, and every call the
 * adapter made on the wire, with credentials and guest contact details redacted.
 */
export function jobAudit(adapter: PosAdapter, payload: unknown, outcome: unknown) {
  const exchanges = adapter.takeExchanges?.() ?? [];
  const clean = (value: unknown) => JSON.stringify(scrubbed(adapter, redact(value)));
  return {
    request: payload === null && exchanges.length === 0 ? null : clean({ payload, sent: exchanges.map((e) => e.request) }),
    response: clean({ outcome, received: exchanges.map((e) => e.response) }),
  };
}

const scrubbed = <T>(adapter: PosAdapter, value: T): T => (adapter.scrub ? adapter.scrub(value) : value);

/**
 * The error with the adapter's credential cut out of its message, stack and detail, so what is kept on
 * the job row and sent to Sentry never carries it (a POS reply can echo the token back).
 */
export function scrubbedError(adapter: PosAdapter, error: unknown): Error {
  const original = error instanceof Error ? error : new Error(String(error));
  const clean =
    original instanceof PosError
      ? new PosError(scrubbed(adapter, original.message), original.retryable, scrubbed(adapter, original.detail))
      : new Error(scrubbed(adapter, original.message));
  clean.name = original.name;
  if (original.stack) clean.stack = scrubbed(adapter, original.stack);
  return clean;
}

/** A failure as kept on the job row: its message, whether a retry can help, and what the POS said. */
export const failureOutcome = (error: unknown) => ({
  error: (error as Error).message,
  retryable: error instanceof PosError ? error.retryable : true,
  ...(error instanceof PosError && error.detail !== undefined ? { detail: error.detail } : {}),
});

/*
 * Due times are compared on the database clock. `next_run_at` defaults to the database's now(),
 * which has microseconds; a JavaScript Date has milliseconds and comes from another clock, so a job
 * queued and run within the same millisecond (or on a runner whose clock is behind the database)
 * would look not yet due. Tests pass an explicit `now` to step through backoff.
 */
export const clock = (now: Date | undefined) => now ?? sql<Date>`now()`;
export const after = (now: Date | undefined, ms: number) =>
  now ? new Date(now.getTime() + ms) : sql<Date>`now() + make_interval(secs => ${ms / 1000})`;

/** How long a push waits for a Counter transaction that holds the order row before it retries later. */
export const LOCK_WAIT_MS = 10 * 1000;

/** A failure of the send (or of reading what to send), carried out of the push transaction. */
class PushFailed extends Error {
  constructor(override readonly cause: unknown) {
    super("push failed");
  }
}

/**
 * How long one call to the POS can take at most: the transport's own abort (`timeout_ms` of a live
 * integration, at most 50 s). 0 for an adapter that answers at once (the fixture) or declares none.
 */
export const sendTimeoutOf = (adapter: PosAdapter): number => adapter.sendTimeoutMs ?? 0;

/** Shortest lease, which also covers the database work around a send (the lock wait, the record). */
export const RUN_LEASE_FLOOR_MS = 60 * 1000;

/**
 * How long a claimed job belongs to its worker. It is a worker-death detector, not a send bound: it
 * is three times the transport timeout that bounds the send (at least RUN_LEASE_FLOOR_MS), so a job
 * still `running` after it means its worker died. Another worker then runs it again, and the POS
 * de-duplicates by the order's idempotency key.
 */
export const runLeaseMs = (adapter: PosAdapter): number => Math.max(RUN_LEASE_FLOOR_MS, 3 * sendTimeoutOf(adapter));

/** Extra time a menu push gets past the transport's own timeout before this side gives up on it. */
const MENU_TIMEOUT_MARGIN_MS = 10 * 1000;

/**
 * How long one menu push may take before it counts as failed and is retried: the transport timeout
 * plus a margin, so the transport's abort normally fires first. Well inside the lease. Order pushes
 * have no timer of their own: the transport's abort bounds them (see runOrderPushJob).
 */
export const menuPushTimeoutMs = (adapter: PosAdapter): number => sendTimeoutOf(adapter) + MENU_TIMEOUT_MARGIN_MS;

/** The work, or a retryable failure once it has taken longer than `ms`. */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PosError(`POS did not answer within ${ms / 1000} s`, true)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Queued or failed and due, or running with its worker's lease run out. */
export const dueNow = (now: Date | undefined) => (eb: ExpressionBuilder<DB, "integration_jobs">) =>
  eb.or([
    eb.and([eb("status", "in", ["queued", "failed"]), eb("next_run_at", "<=", clock(now))]),
    eb.and([eb("status", "=", "running"), eb("lease_expires_at", "<=", clock(now))]),
  ]);

/**
 * Runs one push_order job if it is due. Safe to call from several workers: only one claims it.
 *
 * The send has no timeout of its own: the adapter's transport bounds it (HttpEsbTransport aborts at
 * `timeout_ms`, at most 50 s; the fixture answers at once). A timer here would give up while the
 * request is still on the wire, release the order row, and let a cancel land on an order the POS then
 * accepts. So the row stays locked until the request has really ended, answered or aborted.
 */
export async function runOrderPushJob(db: Kysely<DB>, jobId: string, adapter: PosAdapter, now?: Date): Promise<JobOutcome> {
  const job = await db
    .updateTable("integration_jobs")
    // The lease: a worker that dies mid-push leaves the job running until it expires, then another takes it.
    .set((eb) => ({ status: "running", attempts: eb("attempts", "+", 1), lease_expires_at: after(now, runLeaseMs(adapter)) }))
    .where("id", "=", jobId)
    .where("action", "=", PUSH_ORDER)
    .where(dueNow(now))
    .returning(["id", "integration_id", "entity_id", "attempts"])
    .executeTakeFirst();
  if (!job) return "skipped";

  // The order may have been cancelled or refunded since it was queued. Re-read it, scoped to the
  // integration's merchant (and store), and lock its row until the push has ended: a Counter
  // cancel, void or refund writes that row, so it waits for the push and lands on a `sent_to_pos`
  // order (the usual "cancel after sent" case) instead of racing a send it cannot see. The runner
  // waits at most LOCK_WAIT_MS for a Counter transaction that holds the row.
  let request: Awaited<ReturnType<typeof loadSubmission>> | null = null;
  /** Set as soon as the POS has accepted: from then on the push is never retried. */
  const accepted: { receipt?: PosOrderReceipt; recorded?: boolean; recordError?: unknown } = {};
  let blocked = false;
  try {
    await db.transaction().execute(async (trx) => {
      await sql`set local lock_timeout = ${sql.lit(`${LOCK_WAIT_MS}ms`)}`.execute(trx);
      const current = await trx
        .selectFrom("orders as o")
        .innerJoin("integrations as i", "i.merchant_id", "o.merchant_id")
        .select(["o.status", "o.payment_status", "o.grand_total", "o.is_test", "o.kitchen_awaits_payment"])
        .where("i.id", "=", job.integration_id)
        .where("o.id", "=", job.entity_id)
        .where((eb) => eb.or([eb("i.store_id", "is", null), eb("i.store_id", "=", eb.ref("o.store_id"))]))
        .forUpdate("o")
        .executeTakeFirst();
      let blocker = current ? pushBlocker(current) : `order ${job.entity_id} is not covered by integration ${job.integration_id}`;
      try {
        if (!blocker) {
          request = await loadSubmission(trx, job.entity_id, await loadPosMappings(trx, job.integration_id));
          // Every item was voided: there is nothing for the kitchen, so nothing is sent.
          if (request.lines.length === 0) blocker = NO_ITEMS;
        }
      } catch (error) {
        throw new PushFailed(error);
      }
      if (blocker) {
        await trx
          .updateTable("integration_jobs")
          .set({
            status: "dead",
            lease_expires_at: null,
            ...jobAudit(adapter, null, { skipped: blocker, orderStatus: current?.status ?? null, paymentStatus: current?.payment_status ?? null }),
            last_error: blocker,
          })
          .where("id", "=", job.id)
          .where("status", "=", "running")
          .execute();
        blocked = true;
        return;
      }

      try {
        accepted.receipt = await adapter.submitOrder(request!);
      } catch (error) {
        // Nothing was written in this transaction; roll it back and record the failure outside it.
        throw new PushFailed(error);
      }

      // The POS has the order. Record that in a savepoint, so a failure to write it is caught here
      // and written again after the commit, never turned into a retry that sends the order twice.
      await sql`savepoint job_success`.execute(trx);
      try {
        accepted.recorded = await recordSuccess(trx, job.id, adapter, request, accepted.receipt);
        await sql`release savepoint job_success`.execute(trx);
      } catch (error) {
        await sql`rollback to savepoint job_success`.execute(trx);
        accepted.recordError = error;
        return;
      }
      // The order's own status goes in another savepoint, so its failure cannot undo the success above.
      await markSentSafely(trx, job.entity_id, adapter, accepted.receipt, true);
    });
  } catch (raw) {
    if (accepted.receipt) {
      // Accepted, but the transaction around the record failed (the commit, say): record it again below.
      accepted.recorded = undefined;
      accepted.recordError = raw;
    } else {
      return recordFailure(db, job, adapter, request, raw instanceof PushFailed ? raw.cause : raw, now);
    }
  }
  if (blocked) return "skipped";
  const receipt = accepted.receipt!;

  if (accepted.recorded === undefined) {
    // The success could not be written with the lock held. Write it now on its own; if even that
    // fails, end the job dead (not failed) so nothing sends the order again, and tell a person.
    try {
      accepted.recorded = await recordSuccess(db, job.id, adapter, request, receipt);
    } catch (error) {
      const message = `accepted by POS as ${receipt.posOrderId}, recording the success failed: ${(error as Error).message}`;
      await db
        .updateTable("integration_jobs")
        .set({ status: "dead", lease_expires_at: null, external_ref: receipt.posOrderId, last_error: message })
        .where("id", "=", job.id)
        .execute();
      captureServerError(scrubbedError(adapter, error), {
        service: "pos",
        tags: { provider: adapter.provider, order_id: job.entity_id, step: "record_accepted_push" },
        extra: { first_error: (scrubbedError(adapter, accepted.recordError) as Error).message },
      });
      await markSentSafely(db, job.entity_id, adapter, receipt, false);
      return "dead";
    }
    await markSentSafely(db, job.entity_id, adapter, receipt, false);
  }
  // The job was marked dead meanwhile; the order still went to the POS, but this job is not the one that counts.
  if (!accepted.recorded) return "skipped";
  trackServer("pos.order_pushed", { order_id: job.entity_id, provider: adapter.provider, attempt: job.attempts }, systemActor("pos"));
  return "succeeded";
}

/** Writes a push the POS accepted as succeeded; false when the job was marked dead meanwhile (a duplicate). */
async function recordSuccess(
  db: Kysely<DB>,
  jobId: string,
  adapter: PosAdapter,
  request: unknown,
  receipt: PosOrderReceipt,
): Promise<boolean> {
  const recorded = await db
    .updateTable("integration_jobs")
    .set({ status: "succeeded", lease_expires_at: null, external_ref: receipt.posOrderId, ...jobAudit(adapter, request, receipt), last_error: null })
    .where("id", "=", jobId)
    // A job marked dead meanwhile (a duplicate of another live push) stays dead; the POS has the order either way.
    .where("status", "!=", "dead")
    .executeTakeFirst();
  return Number(recorded.numUpdatedRows) > 0;
}

/** Marks the order sent_to_pos; a failure is reported and never undoes the recorded push. */
async function markSentSafely(db: Kysely<DB>, orderId: string, adapter: PosAdapter, receipt: PosOrderReceipt, inTransaction: boolean) {
  if (inTransaction) await sql`savepoint order_status`.execute(db);
  try {
    await setOrderStatus(db, orderId, ["placed", "pos_failed"], "sent_to_pos", `${adapter.provider} ${receipt.posOrderId}`);
    if (inTransaction) await sql`release savepoint order_status`.execute(db);
  } catch (error) {
    if (inTransaction) await sql`rollback to savepoint order_status`.execute(db);
    // The job stays as recorded and is not run again; the order keeps its status until someone looks.
    captureServerError(scrubbedError(adapter, error), {
      service: "pos",
      tags: { provider: adapter.provider, order_id: orderId, step: "order_status_after_push" },
    });
  }
}

/** A push that did not reach the POS (or was refused): retried with backoff, or dead after MAX_ATTEMPTS. */
async function recordFailure(
  db: Kysely<DB>,
  job: { id: string; entity_id: string; attempts: number },
  adapter: PosAdapter,
  request: unknown,
  raw: unknown,
  now: Date | undefined,
): Promise<JobOutcome> {
  const error = scrubbedError(adapter, raw);
  // An unexpected error (database, lock wait, bug) is retried; only a PosError can say a retry is pointless.
  const retryable = error instanceof PosError ? error.retryable : true;
  const dead = !retryable || job.attempts >= MAX_ATTEMPTS;
  const failed = await db
    .updateTable("integration_jobs")
    .set({
      status: dead ? "dead" : "failed",
      lease_expires_at: null,
      next_run_at: after(now, backoffMs(job.attempts)),
      ...jobAudit(adapter, request, failureOutcome(error)),
      last_error: error.message,
    })
    .where("id", "=", job.id)
    .where("status", "!=", "dead")
    .executeTakeFirst();
  // A job marked dead meanwhile is a duplicate: the live job for this order decides its fate.
  if (Number(failed.numUpdatedRows) === 0) return "skipped";
  if (dead) await setOrderStatus(db, job.entity_id, ["placed"], "pos_failed", error.message);
  trackServer(
    "pos.order_push_failed",
    { order_id: job.entity_id, provider: adapter.provider, attempt: job.attempts, retryable, gave_up: dead },
    systemActor("pos"),
  );
  // Retries are expected; an order the POS never received needs a person.
  if (dead) captureServerError(error, { service: "pos", tags: { provider: adapter.provider, order_id: job.entity_id, attempt: job.attempts } });
  return dead ? "dead" : "retry";
}

/**
 * Ids of due jobs of one action, shared across integrations: each integration with due work gets up
 * to ceil(limit / integrations with due work) jobs (its oldest first), and capacity one of them does
 * not use goes to the others, in turns. One merchant's backlog therefore cannot use up a pass while
 * another merchant's push waits. `integrationIds` limits them to those integrations, so jobs held
 * back for one integration are not taken either.
 */
export async function dueJobIds(db: Kysely<DB>, action: string, now: Date | undefined, limit: number, integrationIds?: string[]): Promise<string[]> {
  if (integrationIds?.length === 0) return [];
  const rows = await db
    .with("due", (qb) =>
      qb
        .selectFrom("integration_jobs")
        .select([
          "id",
          "integration_id",
          "next_run_at",
          sql<number>`row_number() over (partition by integration_id order by next_run_at, id)`.as("turn"),
        ])
        .where("action", "=", action)
        .$if(integrationIds !== undefined, (inner) => inner.where("integration_id", "in", integrationIds!))
        .where(dueNow(now)),
    )
    .with("share", (qb) =>
      qb.selectFrom("due").select(sql<number>`ceil(${limit}::numeric / greatest(count(distinct integration_id), 1))`.as("cap")),
    )
    .selectFrom(["due", "share"])
    .select("due.id")
    // Each integration's share first, then the leftover capacity in turns.
    .orderBy(sql`due.turn > share.cap`)
    .orderBy("due.turn")
    .orderBy("due.next_run_at")
    .orderBy("due.id")
    .limit(limit)
    .execute();
  return rows.map((row) => row.id);
}

/** Ids of push_order jobs that are due, in turns across integrations (`dueJobIds`), for a worker loop. */
export const duePushJobs = (db: Kysely<DB>, now?: Date, limit = 20, integrationIds?: string[]): Promise<string[]> =>
  dueJobIds(db, PUSH_ORDER, now, limit, integrationIds);
