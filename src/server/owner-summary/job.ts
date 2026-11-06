import "server-only";
import { sql, type Kysely } from "kysely";
import {
  buildSummary,
  consentBody,
  CONSENT_TEMPLATE_VARIABLES,
  summaryVariables,
  SUMMARY_TEMPLATE_VARIABLES,
  type SummaryContent,
} from "@/lib/owner-summary/content";
import { dueBusinessDate } from "@/lib/owner-summary/schedule";
import { ProviderError, ProviderNotConfigured, senderModes, type MessageSender, type ProviderLog, type SendResult } from "@/server/crm/messaging";
import { chooseSender } from "@/server/whatsapp/choose-sender";
import { crmDb } from "@/server/crm/db";
import { recordWhatsAppOutcome, type WhatsAppGuard } from "@/server/crm/wa-sender-state";
import type { DB } from "@/server/db/types";
import { captureServerError } from "@/server/telemetry/posthog";
import { loadSummaryFacts, merchantClock, studioBaseUrl } from "./facts";

/*
 * The daily summary's job (ADR-054), run by the CRM tick every minute. For each merchant with the
 * summary on whose send time has come, the day's message is built once (one owner_summaries row per
 * merchant and business date) and queued once per recipient who agreed (idempotency key
 * summary:<date>:<recipient>), in one transaction. Then due messages are sent through the configured
 * MessageSender with a lease, as CRM's dispatch does, so overlapping ticks never send one twice.
 */

const MERCHANTS_PER_TICK = 20;
const SEND_LEASE_MS = 5 * 60_000;
const NOT_CONFIGURED_RETRY_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;

export interface OwnerSummaryReport {
  built: number;
  sent: number;
  failed: number;
  waiting: number;
}

type Env = Record<string, string | undefined>;

export async function runOwnerSummaries(
  db: Kysely<DB>,
  sender: MessageSender | null,
  now = new Date(),
  env: Env = process.env,
  guard: WhatsAppGuard | null = null,
): Promise<OwnerSummaryReport> {
  const built = await buildDueSummaries(db, now, env);
  const delivery = await dispatchOwnerSummaryMessages(db, sender, now, env, { guard });
  return { built, ...delivery };
}

async function buildDueSummaries(db: Kysely<DB>, now: Date, env: Env): Promise<number> {
  const settings = await db
    .selectFrom("owner_summary_settings as o")
    .innerJoin("merchants as m", "m.id", "o.merchant_id")
    .select(["o.merchant_id", sql<string | null>`to_char(o.send_time, 'HH24:MI')`.as("send_time")])
    .where("o.enabled", "=", true)
    .where("m.status", "=", "active")
    .orderBy("o.merchant_id")
    .execute();
  let built = 0;
  for (const setting of settings) {
    if (built >= MERCHANTS_PER_TICK) break;
    try {
      const clock = await merchantClock(db, setting.merchant_id, setting.send_time);
      const date = dueBusinessDate(now, clock.timeZone, clock.offsetFor);
      if (!date) continue;
      const exists = await db
        .selectFrom("owner_summaries")
        .select("id")
        .where("merchant_id", "=", setting.merchant_id)
        .where(sql<boolean>`business_date = ${date}::date`)
        .executeTakeFirst();
      if (exists) continue;
      const content = buildSummary(await loadSummaryFacts(db, setting.merchant_id, date, studioBaseUrl(env), now));
      if (await saveAndQueue(db, setting.merchant_id, date, content, now)) built++;
    } catch (error) {
      // One merchant's broken data never stops the others' summaries.
      captureServerError(error, { service: "crm", tags: { job: "owner_summary", step: "build" } });
    }
  }
  return built;
}

/** Stores the day's message and queues it for every recipient who agreed. False when another tick already did. */
export async function saveAndQueue(db: Kysely<DB>, merchantId: string, date: string, content: SummaryContent, now: Date): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const summary = await trx
      .insertInto("owner_summaries")
      .values({ merchant_id: merchantId, business_date: date, header: content.header, lines: JSON.stringify(content.lines), body: content.body, built_at: now })
      .onConflict((oc) => oc.columns(["merchant_id", "business_date"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!summary) return false;
    const recipients = await trx
      .selectFrom("owner_summary_recipients")
      .select(["id", "phone"])
      .where("merchant_id", "=", merchantId)
      .where("status", "=", "active")
      .where("removed_at", "is", null)
      .execute();
    if (recipients.length) {
      await trx
        .insertInto("owner_summary_messages")
        .values(
          recipients.map((r) => ({
            merchant_id: merchantId,
            recipient_id: r.id,
            summary_id: summary.id,
            kind: "summary",
            idempotency_key: `summary:${date}:${r.id}`,
            to_phone: r.phone,
            body: content.body,
            variables: JSON.stringify(summaryVariables(content)),
            created_at: now,
            send_after: now,
          })),
        )
        .onConflict((oc) => oc.columns(["merchant_id", "idempotency_key"]).doNothing())
        .execute();
    }
    return true;
  });
}

/**
 * "Kirim contoh": the given content to one recipient who agreed. The nonce comes from the form, so a
 * double click or a resubmitted form queues one message. Returns the message id.
 */
export async function queueSample(
  db: Kysely<DB>,
  merchantId: string,
  recipientId: string,
  content: SummaryContent,
  nonce: string,
  now = new Date(),
  /** Set for someone who may send a sample only to their own number (#259): the recipient must be theirs. */
  ownNumberOf?: string,
): Promise<string | null> {
  let query = db
    .selectFrom("owner_summary_recipients")
    .select(["id", "phone"])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", recipientId)
    .where("status", "=", "active")
    .where("removed_at", "is", null);
  if (ownNumberOf !== undefined) query = query.where("membership_id", "=", ownNumberOf);
  const recipient = await query.executeTakeFirst();
  if (!recipient) return null;
  const row = await db
    .insertInto("owner_summary_messages")
    .values({
      merchant_id: merchantId,
      recipient_id: recipient.id,
      kind: "sample",
      idempotency_key: `sample:${nonce}`,
      to_phone: recipient.phone,
      body: content.body,
      variables: JSON.stringify(summaryVariables(content)),
      created_at: now,
      send_after: now,
    })
    .onConflict((oc) => oc.columns(["merchant_id", "idempotency_key"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  return row?.id ?? null;
}

const logJson = (log: ProviderLog | undefined) => (log ? JSON.stringify(log) : null);

function storedVariables(value: unknown): Record<string, string> {
  const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  const out: Record<string, string> = {};
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    for (const [key, text] of Object.entries(parsed as Record<string, unknown>)) if (typeof text === "string") out[key] = text;
  }
  return out;
}

/**
 * Sends due messages. Claimed in a short transaction (SKIP LOCKED, pushed back by a lease) and sent
 * outside it; the row id goes to the provider as its idempotency key. Without a WhatsApp sender the
 * messages stay queued. A missing template or link keeps a message waiting with the reason, without
 * using an attempt; a provider that says a retry cannot help fails it at once.
 */
export async function dispatchOwnerSummaryMessages(
  db: Kysely<DB>,
  sender: MessageSender | null,
  now = new Date(),
  env: Env = process.env,
  options: { ids?: readonly string[]; limit?: number; guard?: WhatsAppGuard | null } = {},
): Promise<{ sent: number; failed: number; waiting: number }> {
  const result = { sent: 0, failed: 0, waiting: 0 };
  const guard = options.guard ?? null;
  if (!sender?.channels.includes("whatsapp")) return result;
  if (options.ids && options.ids.length === 0) return result;
  const mode = senderModes(env).whatsapp === "fake" ? "fake" : "live";
  const due = await db.transaction().execute(async (trx) => {
    let query = trx
      .selectFrom("owner_summary_messages")
      .select(["id", "merchant_id", "kind", "to_phone", "body", "variables", "attempts"])
      .where("status", "=", "queued")
      .where("send_after", "<=", now)
      .orderBy("send_after")
      .limit(options.limit ?? 100)
      .forUpdate()
      .skipLocked();
    if (options.ids) query = query.where("id", "in", [...options.ids]);
    const rows = await query.execute();
    if (rows.length) {
      await trx
        .updateTable("owner_summary_messages")
        .set({ send_after: new Date(now.getTime() + SEND_LEASE_MS) })
        .where("id", "in", rows.map((r) => r.id))
        .execute();
    }
    return rows;
  });

  for (const message of due) {
    const variables = storedVariables(message.variables);
    const order = message.kind === "consent" ? CONSENT_TEMPLATE_VARIABLES : SUMMARY_TEMPLATE_VARIABLES;
    let sent: SendResult;
    let numberGuard = guard;
    try {
      // OpenWA sends the rendered text and needs no approved template (ADR-073 as amended), so there is
      // no template to wait for: the message goes as soon as its variables are filled.
      const empty = order.find((key) => !variables[key]?.trim());
      if (empty) throw new ProviderNotConfigured(`Isi {{${empty}}} kosong; pesan menunggu sampai bisa diisi.`);
      const chosen = await chooseSender(db, { merchantId: message.merchant_id, purpose: "transactional", kind: "summary", now }, { shared: { sender, guard }, env });
      if (!chosen.ok) throw new ProviderNotConfigured("WhatsApp belum tersambung. Pesan menunggu sampai nomor pengirim tersambung.");
      numberGuard = chosen.guard;
      sent = await chosen.sender.send({
        id: message.id,
        channel: "whatsapp",
        to: message.to_phone,
        subject: null,
        // A consent body is stored with its link masked; the one sent carries the real link.
        body: message.kind === "consent" ? consentBody(variables.nama ?? "", variables.usaha ?? "", variables.tautan ?? "") : message.body,
        // No provider template and no numbered parameters: OpenWA sends the rendered text.
        variables,
      });
      if (numberGuard) await recordWhatsAppOutcome(crmDb(db), numberGuard, "sent", now);
    } catch (error) {
      if (numberGuard && !(error instanceof ProviderNotConfigured)) {
        await recordWhatsAppOutcome(crmDb(db), numberGuard, "failed", now);
      }
      if (error instanceof ProviderNotConfigured) {
        await db
          .updateTable("owner_summary_messages")
          .set({ error: error.message.slice(0, 500), send_after: new Date(now.getTime() + NOT_CONFIGURED_RETRY_MS) })
          .where("id", "=", message.id)
          .where("status", "=", "queued")
          .execute();
        result.waiting++;
        continue;
      }
      const attempts = message.attempts + 1;
      const giveUp = attempts >= MAX_ATTEMPTS || (error instanceof ProviderError && !error.retryable);
      if (!(error instanceof ProviderError)) captureServerError(error, { service: "crm", tags: { job: "owner_summary", step: "send" } });
      await db
        .updateTable("owner_summary_messages")
        .set({
          status: giveUp ? "failed" : "queued",
          attempts,
          error: error instanceof Error ? error.message.slice(0, 500) : "send failed",
          send_after: new Date(now.getTime() + 2 ** attempts * 60_000),
          ...(error instanceof ProviderError && error.log ? { provider_log: logJson(error.log) } : {}),
        })
        .where("id", "=", message.id)
        .where("status", "=", "queued")
        .execute();
      if (giveUp) result.failed++;
      continue;
    }
    const providerMessageId = String(sent.providerMessageId).slice(0, 200);
    // Only a row still queued becomes sent: one dropped while the provider was answering (the number
    // answered, was removed, or a newer confirmation replaced it) stays failed (review of #343). The
    // provider's id and log are still kept on it, so the outbox shows what did leave.
    const marked = await db
      .updateTable("owner_summary_messages")
      .set({
        status: "sent",
        sent_at: now,
        attempts: message.attempts + 1,
        error: null,
        sent_mode: mode,
        provider_message_id: providerMessageId,
        provider_log: logJson(sent.log),
      })
      .where("id", "=", message.id)
      .where("status", "=", "queued")
      .executeTakeFirst();
    if (Number(marked.numUpdatedRows) > 0) {
      result.sent++;
      continue;
    }
    await db
      .updateTable("owner_summary_messages")
      .set({ provider_message_id: providerMessageId, provider_log: logJson(sent.log) })
      .where("id", "=", message.id)
      .execute();
  }
  return result;
}

export interface OutboxRow {
  id: string;
  kind: "summary" | "consent" | "sample";
  recipientName: string;
  body: string;
  status: "queued" | "sent" | "failed";
  sentMode: "live" | "fake" | null;
  error: string | null;
  createdAt: Date;
  sentAt: Date | null;
}

/** The merchant's latest messages, newest first, for Studio. */
export async function listOutbox(db: Kysely<DB>, merchantId: string, limit = 10): Promise<OutboxRow[]> {
  const rows = await db
    .selectFrom("owner_summary_messages as m")
    .innerJoin("owner_summary_recipients as r", (join) => join.onRef("r.id", "=", "m.recipient_id").onRef("r.merchant_id", "=", "m.merchant_id"))
    .select(["m.id", "m.kind", "r.name", "m.body", "m.status", "m.sent_mode", "m.error", "m.created_at", "m.sent_at"])
    .where("m.merchant_id", "=", merchantId)
    .orderBy("m.created_at", "desc")
    .orderBy("m.id")
    .limit(limit)
    .execute();
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as OutboxRow["kind"],
    recipientName: r.name,
    body: r.body,
    status: r.status as OutboxRow["status"],
    sentMode: r.sent_mode as OutboxRow["sentMode"],
    error: r.error,
    createdAt: r.created_at,
    sentAt: r.sent_at,
  }));
}

/** The built message of a date, when the job already made it. */
export async function storedSummary(db: Kysely<DB>, merchantId: string, date: string): Promise<(SummaryContent & { builtAt: Date }) | null> {
  const row = await db
    .selectFrom("owner_summaries")
    .select(["header", "lines", "body", "built_at"])
    .where("merchant_id", "=", merchantId)
    .where(sql<boolean>`business_date = ${date}::date`)
    .executeTakeFirst();
  if (!row) return null;
  const lines = (typeof row.lines === "string" ? JSON.parse(row.lines) : row.lines) as string[];
  return { header: row.header, lines, body: row.body, builtAt: row.built_at };
}
