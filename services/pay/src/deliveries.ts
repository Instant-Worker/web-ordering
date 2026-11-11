import { createHmac } from "node:crypto";
import { sql } from "kysely";
import type { Deps } from "./deps.ts";
import { decryptSecret } from "./secrets.ts";

/** After failed attempt n the next one waits RETRY[n - 1]; a failure after the last wait makes the delivery dead (PRD 11.4). */
const MINUTE = 60_000;
const RETRY_MS = [1, 5, 15, 60, 180, 360, 720, 1440].map((m) => m * MINUTE);
const LEASE_MS = 30_000;

/** `t=<unix>,v1=<hex>` where v1 = HMAC-SHA256 of `<t>.<body>` under the subscription's signing secret. */
export function signBody(secret: string, body: string, now: Date): string {
  const t = Math.floor(now.getTime() / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/**
 * Sends what is due. A delivery is claimed by pushing its next_attempt_at out by a lease, so two workers never
 * send the same one; it waits while an earlier event of the same payment and subscription is still pending
 * (best effort order, PRD 11.4). Success is a 2xx within 10 seconds.
 */
export async function deliverDue(deps: Deps, limit = 20): Promise<number> {
  const key = deps.secretsKey;
  if (!key) return 0;
  const now = deps.now();
  const claimed = await sql<{ delivery_id: string }>`
    UPDATE deliveries_out SET next_attempt_at = ${new Date(now.getTime() + LEASE_MS)}
    WHERE delivery_id IN (
      SELECT d.delivery_id FROM deliveries_out d
      JOIN events e ON e.merchant_id = d.merchant_id AND e.seq = d.seq
      WHERE d.status = 'pending' AND d.next_attempt_at <= ${now}
        AND NOT EXISTS (
          SELECT 1 FROM deliveries_out o JOIN events oe ON oe.merchant_id = o.merchant_id AND oe.seq = o.seq
          WHERE o.subscription_id = d.subscription_id AND o.status = 'pending' AND e.payment_id IS NOT NULL AND oe.payment_id = e.payment_id AND o.seq < d.seq)
      ORDER BY d.next_attempt_at LIMIT ${limit} FOR UPDATE OF d SKIP LOCKED)
    RETURNING delivery_id`.execute(deps.db);
  for (const { delivery_id } of claimed.rows)
    await sendOne(deps, key, delivery_id);
  return claimed.rows.length;
}

async function sendOne(
  deps: Deps,
  key: Buffer,
  deliveryId: string,
): Promise<void> {
  const row = await deps.db
    .selectFrom("deliveries_out as d")
    .innerJoin(
      "subscriptions_out as s",
      "s.subscription_id",
      "d.subscription_id",
    )
    .innerJoin("events as e", (j) =>
      j
        .onRef("e.merchant_id", "=", "d.merchant_id")
        .onRef("e.seq", "=", "d.seq"),
    )
    .select([
      "d.attempt",
      "s.url",
      "s.signing_secret_enc",
      "e.event_id",
      "e.seq",
      "e.type",
      "e.created_at",
      "e.merchant_id",
      "e.livemode",
      "e.data",
    ])
    .where("d.delivery_id", "=", deliveryId)
    .executeTakeFirstOrThrow();
  const body = JSON.stringify({
    event_id: row.event_id,
    seq: row.seq,
    type: row.type,
    created_at: row.created_at.toISOString(),
    merchant_id: row.merchant_id,
    livemode: row.livemode,
    data: row.data,
  });
  let status: number | null = null;
  try {
    status = (
      await deps.deliver({
        url: row.url,
        headers: {
          "content-type": "application/json",
          "user-agent": "Servana-Pay",
          "pay-signature": signBody(
            decryptSecret(key, row.signing_secret_enc),
            body,
            deps.now(),
          ),
        },
        body,
      })
    ).status;
  } catch {
    status = null;
  }
  const attempt = row.attempt + 1;
  const done = status !== null && status >= 200 && status < 300;
  const wait = RETRY_MS[attempt - 1];
  await deps.db
    .updateTable("deliveries_out")
    .set(
      done
        ? {
            status: "delivered",
            attempt,
            response_code: status,
            next_attempt_at: null,
          }
        : wait === undefined
          ? {
              status: "dead",
              attempt,
              response_code: status,
              next_attempt_at: null,
            }
          : {
              attempt,
              response_code: status,
              next_attempt_at: new Date(deps.now().getTime() + wait),
            },
    )
    .where("delivery_id", "=", deliveryId)
    .execute();
}
