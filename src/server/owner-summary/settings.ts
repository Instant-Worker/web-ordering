import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { normalizePhone } from "@/lib/contact";
import { consentBody, CONSENT_TEMPLATE_VARIABLES, maskConsentLink } from "@/lib/owner-summary/content";
import type { DB } from "@/server/db/types";
import { studioBaseUrl } from "./facts";

/*
 * The daily summary's setting and recipients (ADR-054). Who may call these is checked by the caller
 * (`report.read` across every store); every query here is the merchant's own.
 */

export class SummaryError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

export const MAX_RECIPIENTS = 5;
/** How long a confirmation link works. */
export const CONSENT_DAYS = 7;
const SEND_TIME = /^([01]\d|2[0-3]):(00|15|30|45)$/;

export interface SummarySetting {
  enabled: boolean;
  /** "22:30", or null for 30 minutes after the last store closes. */
  sendTime: string | null;
}

export interface SummaryRecipient {
  id: string;
  name: string;
  phone: string;
  status: "pending" | "active" | "declined";
  consentExpiresAt: Date | null;
  answeredAt: Date | null;
}

export async function getSetting(db: Kysely<DB>, merchantId: string): Promise<SummarySetting> {
  const row = await db
    .selectFrom("owner_summary_settings")
    .select(["enabled", sql<string | null>`to_char(send_time, 'HH24:MI')`.as("send_time")])
    .where("merchant_id", "=", merchantId)
    .executeTakeFirst();
  return { enabled: row?.enabled ?? false, sendTime: row?.send_time ?? null };
}

/** "auto", or a quarter hour "HH:MM". Anything else is refused, never guessed. */
export function parseSendTime(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "auto") return null;
  if (!SEND_TIME.test(text)) throw new SummaryError("Pilih jam kirim per 15 menit, atau setelah toko tutup.", "sendTime");
  return text;
}

export async function saveSetting(db: Kysely<DB>, merchantId: string, membershipId: string | null, setting: SummarySetting, now = new Date()) {
  const values = { enabled: setting.enabled, send_time: setting.sendTime, updated_by: membershipId, updated_at: now };
  await db
    .insertInto("owner_summary_settings")
    .values({ merchant_id: merchantId, ...values })
    .onConflict((oc) => oc.column("merchant_id").doUpdateSet(values))
    .execute();
}

export async function listRecipients(db: Kysely<DB>, merchantId: string): Promise<SummaryRecipient[]> {
  const rows = await db
    .selectFrom("owner_summary_recipients")
    .select(["id", "name", "phone", "status", "consent_expires_at", "answered_at"])
    .where("merchant_id", "=", merchantId)
    .where("removed_at", "is", null)
    .orderBy("created_at")
    .execute();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    phone: r.phone,
    status: r.status as SummaryRecipient["status"],
    consentExpiresAt: r.consent_expires_at,
    answeredAt: r.answered_at,
  }));
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Adds a number and queues its confirmation message. The number receives nothing else until it agrees. */
export async function addRecipient(
  db: Kysely<DB>,
  merchantId: string,
  membershipId: string | null,
  input: { name: unknown; phone: unknown },
  now = new Date(),
): Promise<string> {
  const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 60) throw new SummaryError("Isi nama penerima, paling panjang 60 huruf.", "name");
  const phone = normalizePhone(typeof input.phone === "string" ? input.phone : null);
  if (!phone) throw new SummaryError("Nomor WhatsApp tidak valid. Contoh: 0812-3456-7890.", "phone");
  return db.transaction().execute(async (trx) => {
    // One writer per merchant at a time, so the limit and the duplicate check hold.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`owner-summary:recipients:${merchantId}`}, 0))`.execute(trx);
    const current = await trx
      .selectFrom("owner_summary_recipients")
      .select(["phone"])
      .where("merchant_id", "=", merchantId)
      .where("removed_at", "is", null)
      .execute();
    if (current.some((r) => r.phone === phone)) throw new SummaryError("Nomor ini sudah ada di daftar penerima.", "phone");
    if (current.length >= MAX_RECIPIENTS) throw new SummaryError(`Paling banyak ${MAX_RECIPIENTS} penerima.`, "phone");
    const row = await trx
      .insertInto("owner_summary_recipients")
      .values({ merchant_id: merchantId, name, phone, added_by: membershipId, created_at: now })
      .returning("id")
      .executeTakeFirstOrThrow();
    await queueConsent(trx, merchantId, row.id, now);
    return row.id;
  });
}

/** A new confirmation link for a recipient who has not agreed yet (the old one stops working). */
export async function resendConsent(db: Kysely<DB>, merchantId: string, recipientId: string, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("owner_summary_recipients")
      .select("status")
      .where("merchant_id", "=", merchantId)
      .where("id", "=", recipientId)
      .where("removed_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new SummaryError("Penerima tidak ditemukan.");
    if (row.status === "active") throw new SummaryError("Penerima ini sudah setuju.");
    await queueConsent(trx, merchantId, recipientId, now);
  });
}

async function queueConsent(trx: Kysely<DB>, merchantId: string, recipientId: string, now: Date) {
  const token = randomBytes(24).toString("base64url");
  const recipient = await trx
    .updateTable("owner_summary_recipients")
    .set({ status: "pending", consent_token_hash: hashToken(token), consent_expires_at: new Date(now.getTime() + CONSENT_DAYS * 86_400_000), answered_at: null })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", recipientId)
    .returning(["name", "phone"])
    .executeTakeFirstOrThrow();
  const merchant = await trx.selectFrom("merchants").select("name").where("id", "=", merchantId).executeTakeFirstOrThrow();
  const sent = await trx
    .selectFrom("owner_summary_messages")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("merchant_id", "=", merchantId)
    .where("recipient_id", "=", recipientId)
    .where("kind", "=", "consent")
    .executeTakeFirstOrThrow();
  const base = studioBaseUrl();
  // Without an address for the link the confirmation cannot work; it waits with the reason instead.
  const link = base ? `${base}/admin/ringkasan-harian/setuju/${token}` : "";
  const values = [recipient.name, merchant.name, link];
  await trx
    .insertInto("owner_summary_messages")
    .values({
      merchant_id: merchantId,
      recipient_id: recipientId,
      kind: "consent",
      idempotency_key: `consent:${recipientId}:${Number(sent.n) + 1}`,
      to_phone: recipient.phone,
      // Studio shows the body in the outbox; the token stays in `variables`, which it does not show.
      body: consentBody(recipient.name, merchant.name, maskConsentLink(link)),
      variables: JSON.stringify(Object.fromEntries(CONSENT_TEMPLATE_VARIABLES.map((key, i) => [key, values[i]]))),
      created_at: now,
      send_after: now,
      ...(link ? {} : { error: "Alamat Studio belum diatur (STUDIO_BASE_URL)." }),
    })
    .execute();
}

/** Removes a number: it gets nothing more, and any message still queued for it is dropped. */
export async function removeRecipient(db: Kysely<DB>, merchantId: string, recipientId: string, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable("owner_summary_recipients")
      .set({ removed_at: now, consent_token_hash: null })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", recipientId)
      .where("removed_at", "is", null)
      .returning("id")
      .executeTakeFirst();
    if (!row) throw new SummaryError("Penerima tidak ditemukan.");
    await trx
      .updateTable("owner_summary_messages")
      .set({ status: "failed", error: "Penerima dihapus sebelum pesan terkirim." })
      .where("merchant_id", "=", merchantId)
      .where("recipient_id", "=", recipientId)
      .where("status", "=", "queued")
      .execute();
  });
}

export interface ConsentRequest {
  merchantName: string;
  recipientName: string;
  status: SummaryRecipient["status"];
}

/** What the confirmation page shows for a token: only names. Null for an unknown, used or expired link. */
export async function findConsent(db: Kysely<DB>, token: string, now = new Date()): Promise<ConsentRequest | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = await db
    .selectFrom("owner_summary_recipients as r")
    .innerJoin("merchants as m", "m.id", "r.merchant_id")
    .select(["m.name as merchant_name", "r.name", "r.status"])
    .where("r.consent_token_hash", "=", hashToken(token))
    .where("r.consent_expires_at", ">", now)
    .where("r.removed_at", "is", null)
    .executeTakeFirst();
  return row ? { merchantName: row.merchant_name, recipientName: row.name, status: row.status as SummaryRecipient["status"] } : null;
}

/** The recipient's answer. The link works once; false when it no longer does. */
export async function answerConsent(db: Kysely<DB>, token: string, accept: boolean, now = new Date()): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return false;
  const row = await db
    .updateTable("owner_summary_recipients")
    .set({ status: accept ? "active" : "declined", answered_at: now, consent_token_hash: null })
    .where("consent_token_hash", "=", hashToken(token))
    .where("consent_expires_at", ">", now)
    .where("removed_at", "is", null)
    .returning("id")
    .executeTakeFirst();
  return Boolean(row);
}
