import type { Deps } from "./deps.ts";
import { eventView } from "./payments.ts";

export interface StreamQuery {
  merchantId: string;
  /** The last seq the client has processed; events with a greater seq are sent. */
  after: number;
  /** Exact types or `prefix.*`; empty means all. */
  types: string[];
  /** Only events of these payments; empty means all. */
  paymentIds: string[];
  /** Only events of payments in these stores (events without a payment are dropped); empty means all. */
  storeIds: string[];
}

export interface StreamOptions {
  pollMs: number;
  keepaliveMs: number;
  signal?: AbortSignal;
  /** Called once when the stream ends, however it ends. */
  onClose?: () => void;
}

export const BATCH = 100;

export const matches = (q: StreamQuery, e: { type: string; payment_id: string | null }) =>
  (q.types.length === 0 || q.types.some((t) => (t.endsWith(".*") ? e.type.startsWith(t.slice(0, -1)) : e.type === t))) &&
  (q.paymentIds.length === 0 || (e.payment_id !== null && q.paymentIds.includes(e.payment_id)));

/** The next page of the merchant's log after `cursor`: `rows` is every event (to move the cursor), `hits` the ones the filter keeps. */
export async function fetchBatch(deps: Deps, q: StreamQuery, cursor: number) {
  let query = deps.db.selectFrom("events").selectAll("events").where("events.merchant_id", "=", q.merchantId).where("events.seq", ">", cursor);
  if (q.storeIds.length > 0) query = query.innerJoin("payments", "payments.payment_id", "events.payment_id").where("payments.store_id", "in", q.storeIds);
  const rows = await query.orderBy("events.seq").limit(BATCH).execute();
  return { rows, hits: rows.filter((e) => matches(q, e)) };
}

/**
 * Server-sent events over the merchant's event log (PRD 11.3): replay from the cursor, then follow it.
 * Pull-based, so a slow client is never read ahead of; the cursor advances past events the filter drops.
 */
export function eventStream(deps: Deps, q: StreamQuery, o: StreamOptions): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let cursor = q.after;
  let lastSent = Date.now();
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    o.onClose?.();
  };
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      o.signal?.addEventListener("abort", done);
    });

  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(enc.encode("retry: 3000\n\n"));
    },
    async pull(ctrl) {
      for (;;) {
        if (closed || o.signal?.aborted) {
          finish();
          return ctrl.close();
        }
        const { rows, hits } = await fetchBatch(deps, q, cursor);
        if (rows.length > 0) {
          cursor = rows[rows.length - 1]!.seq;
          const out = hits.map((e) => `id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(eventView(e))}\n\n`).join("");
          if (out) {
            ctrl.enqueue(enc.encode(out));
            lastSent = Date.now();
            return;
          }
          if (rows.length === BATCH) continue;
        }
        const idle = Date.now() - lastSent;
        if (idle >= o.keepaliveMs) {
          ctrl.enqueue(enc.encode(":keepalive\n\n"));
          lastSent = Date.now();
          return;
        }
        await wait(Math.min(o.pollMs, o.keepaliveMs - idle));
      }
    },
    cancel() {
      finish();
    },
  });
}
