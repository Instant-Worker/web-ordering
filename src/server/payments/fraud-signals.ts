import "server-only";
import { createHash } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { consumeRate } from "@/server/limits";
import { captureServerMessage, systemActor, trackServer } from "@/server/telemetry/posthog";

/*
 * Warnings about payment behaviour that looks like abuse (ADR-034 follow-up, #1492). Nothing here blocks a payment
 * or an order: the owner decided the first step is to warn staff and Servana's admins (13 Nov 2026). A signal is a
 * Sentry warning and a PostHog event, once per subject per hour; the phone is never sent, only a short hash.
 * Servana Pay and Singapay send no fraud status of their own, so these read Order's own rows:
 *  - failed_payments_per_phone: one number whose payments the gateway keeps refusing (card testing, stolen cards);
 *  - open_orders_per_phone: one number holding many orders open, waiting for payment (voucher and buzzer hoarding);
 *  - auto_refunds_per_merchant: late or ended payments refunded again and again for one merchant (a broken
 *    gateway setup, or someone paying codes that were closed).
 */

export type FraudSignalKind = "failed_payments_per_phone" | "open_orders_per_phone" | "auto_refunds_per_merchant";

export interface FraudSignal {
  kind: FraudSignalKind;
  merchantId: string;
  /** A short hash of the phone, or `merchant` for a merchant-wide signal. */
  subject: string;
  count: number;
  windowMinutes: number;
}

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Counts at which a signal is raised: a guest whose card is declined once or twice is normal. */
export const FRAUD_THRESHOLDS = { failedPerPhone: 3, openPerPhone: 4, autoRefundsPerMerchant: 3 } as const;

const hashPhone = (phone: string) => createHash("sha256").update(phone).digest("hex").slice(0, 10);

/** The signals in force now, from the last hour (and day for refunds), before any is reported. Test orders never count. */
export async function findFraudSignals(db: Kysely<DB>, now: Date = new Date()): Promise<FraudSignal[]> {
  const hourAgo = new Date(now.getTime() - HOUR_MS);
  const dayAgo = new Date(now.getTime() - DAY_MS);
  const failed = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["o.merchant_id", "o.customer_phone", sql<string>`count(*)`.as("count")])
    .where("p.status", "=", "failed")
    .where("p.created_at", ">", hourAgo)
    .where("o.is_test", "=", false)
    .where("o.customer_phone", "is not", null)
    .groupBy(["o.merchant_id", "o.customer_phone"])
    .having(sql<boolean>`count(*) >= ${FRAUD_THRESHOLDS.failedPerPhone}`)
    .execute();
  const open = await db
    .selectFrom("orders as o")
    .select(["o.merchant_id", "o.customer_phone", sql<string>`count(*)`.as("count")])
    .where("o.status", "=", "pending_payment")
    .where("o.placed_at", ">", hourAgo)
    .where("o.is_test", "=", false)
    .where("o.customer_phone", "is not", null)
    .groupBy(["o.merchant_id", "o.customer_phone"])
    .having(sql<boolean>`count(*) >= ${FRAUD_THRESHOLDS.openPerPhone}`)
    .execute();
  const refunds = await db
    .selectFrom("refunds as r")
    .innerJoin("orders as o", "o.id", "r.order_id")
    .select(["o.merchant_id", sql<string>`count(*)`.as("count")])
    .where("r.auto_attempted_at", "is not", null)
    .where("r.created_at", ">", dayAgo)
    .where("o.is_test", "=", false)
    .groupBy("o.merchant_id")
    .having(sql<boolean>`count(*) >= ${FRAUD_THRESHOLDS.autoRefundsPerMerchant}`)
    .execute();
  return [
    ...failed.map((row): FraudSignal => ({ kind: "failed_payments_per_phone", merchantId: row.merchant_id, subject: hashPhone(row.customer_phone!), count: Number(row.count), windowMinutes: 60 })),
    ...open.map((row): FraudSignal => ({ kind: "open_orders_per_phone", merchantId: row.merchant_id, subject: hashPhone(row.customer_phone!), count: Number(row.count), windowMinutes: 60 })),
    ...refunds.map((row): FraudSignal => ({ kind: "auto_refunds_per_merchant", merchantId: row.merchant_id, subject: "merchant", count: Number(row.count), windowMinutes: 24 * 60 })),
  ];
}

/** Reports each signal once per subject per hour (a Sentry warning and a PostHog event). Returns the ones reported now. Never blocks anything. */
export async function reportFraudSignals(db: Kysely<DB>, now: Date = new Date()): Promise<FraudSignal[]> {
  const reported: FraudSignal[] = [];
  for (const signal of await findFraudSignals(db, now)) {
    if (!(await consumeRate(db, "payment_fraud_signal", `${signal.kind}:${signal.merchantId}:${signal.subject}`, undefined, now))) continue;
    reported.push(signal);
    captureServerMessage("payment fraud signal", { service: "order", tags: { area: "payments", signal: signal.kind, merchant_id: signal.merchantId, subject: signal.subject }, extra: { count: signal.count, window_minutes: signal.windowMinutes } });
    trackServer("order.payment_fraud_signal", { signal: signal.kind, subject: signal.subject, count: signal.count, window_minutes: signal.windowMinutes }, { ...systemActor("payments"), merchantId: signal.merchantId });
  }
  return reported;
}
