import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { normalizePhone } from "@/lib/contact";
import { consentBody, CONSENT_TEMPLATE_VARIABLES, maskConsentLink } from "@/lib/owner-summary/content";
import type { DB } from "@/server/db/types";
import { zoneLabel } from "@/lib/owner-summary/schedule";
import { studioBaseUrl } from "./facts";

/*
 * The daily summary's setting and recipients (ADR-054). The caller lets in `report.read` across every
 * store; what each person may change is checked here, inside the transaction (#247): the owner or a
 * role with `staff.manage` changes the setting and other people's numbers, everyone else only their
 * own number. Every query here is the merchant's own.
 */

export class SummaryError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

export const MAX_RECIPIENTS = 5;

/** What a confirmation replaced by a newer one says in the outbox: not a failure (#501). */
export const SUPERSEDED_CONSENT = "Diganti konfirmasi yang lebih baru.";
/** How long a confirmation link works. */
export const CONSENT_DAYS = 7;
/** Resends after the first confirmation, for someone who has not answered (#247). */
export const MAX_RESENDS = 3;
const RESEND_GAP_MS = 24 * 3_600_000;
const SEND_TIME = /^([01]\d|2[0-3]):(00|15|30|45)$/;

/** Who is acting on the page. */
export interface SummaryActor {
  membershipId: string | null;
  /** The owner, or a role with `staff.manage`: the setting and other people's numbers. */
  canManageAll: boolean;
}

const NOT_ALLOWED = "Hanya owner atau peran yang boleh mengelola staf yang bisa mengubah ini.";

export interface SummarySetting {
  enabled: boolean;
  /** "22:30", or null for 30 minutes after the last store closes. */
  sendTime: string | null;
}

export interface ResendState {
  /** Resends still allowed. */
  left: number;
  /** From when the next resend may go; null when none may. */
  availableAt: Date | null;
}

export interface SummaryRecipient {
  id: string;
  name: string;
  phone: string;
  status: "pending" | "active" | "declined";
  consentExpiresAt: Date | null;
  /** When the number last agreed or declined; kept when a new confirmation goes, since the limits count from it. */
  answeredAt: Date | null;
  /** The staff member whose own number this is; null for a number someone else added. */
  membershipId: string | null;
  /** The number belongs to an active Owner: only that owner removes it. */
  ownerNumber: boolean;
  resend: ResendState;
}

/** At most one resend per 24 hours after the last confirmation, and MAX_RESENDS after the first. */
export function resendState(consentsSent: number, lastSentAt: Date | null): ResendState {
  const left = Math.max(0, MAX_RESENDS - Math.max(0, consentsSent - 1));
  if (left === 0) return { left, availableAt: null };
  return { left, availableAt: lastSentAt ? new Date(lastSentAt.getTime() + RESEND_GAP_MS) : new Date(0) };
}

export interface RecipientRights {
  remove: boolean;
  /** May ask this number again at all (the 24-hour and total limits come on top). */
  resend: boolean;
}

/**
 * What the actor may do with one number; the page shows only these buttons and the server checks the
 * same rule. Someone who declined is asked again only by themselves, never by someone else.
 */
export function recipientRights(actor: SummaryActor, r: Pick<SummaryRecipient, "membershipId" | "ownerNumber" | "status">): RecipientRights {
  const own = actor.membershipId !== null && r.membershipId === actor.membershipId;
  return {
    remove: own || (actor.canManageAll && !r.ownerNumber),
    resend: r.status !== "active" && (own || (actor.canManageAll && r.status === "pending")),
  };
}

/** Whether a number already in the list may become someone's own: never one whose owner declined. */
export function mayAdopt(r: { status: string }): boolean {
  return r.status !== "declined";
}

/** "Jumat, 16 Okt pukul 22.05 WIB", in the merchant's zone. */
export function whenText(at: Date, timeZone: string): string {
  const day = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "short", timeZone }).format(at);
  const time = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at);
  return `${day} pukul ${time} ${zoneLabel(timeZone)}`;
}

/** Why a resend may not go now, or null when it may. */
export function resendBlockedReason(state: ResendState, now: Date, timeZone: string): string | null {
  if (!state.availableAt) return `Konfirmasi sudah dikirim ulang ${MAX_RESENDS} kali, batasnya. Tidak bisa dikirim ulang lagi.`;
  if (state.availableAt > now) return `Konfirmasi baru bisa dikirim ulang lagi ${whenText(state.availableAt, timeZone)}.`;
  return null;
}

async function merchantZone(db: Kysely<DB>, merchantId: string): Promise<string> {
  const store = await db
    .selectFrom("stores")
    .select("timezone")
    .where("merchant_id", "=", merchantId)
    .where("deleted_at", "is", null)
    .where("is_active", "=", true)
    .orderBy("created_at")
    .orderBy("id")
    .executeTakeFirst();
  return store?.timezone ?? "Asia/Jakarta";
}

/** True when the recipient row `r` is the number of an active Owner of the merchant. */
const OWNER_NUMBER = sql<boolean>`EXISTS (
  SELECT 1 FROM memberships om JOIN roles ro ON ro.id = om.role_id AND ro.merchant_id = om.merchant_id
  WHERE om.id = r.membership_id AND om.merchant_id = r.merchant_id AND om.status = 'active' AND ro.is_system AND ro.name = 'Owner')`;

/**
 * Confirmations sent to each phone at the merchant, over every row it has had (review of #251): the
 * limits key on the number, so removing and adding it again, by anyone, resets nothing. Only messages
 * the provider accepted count (`sent`), and the 24 hours run from the last of those (`sent_at`): a row
 * still `queued` (no template yet, or the tick has not run) or `failed` never reached the phone, so it
 * uses up neither limit and starts no clock (third review of #251). A backlog cannot pile up instead:
 * queueing a confirmation drops the recipient's earlier ones that are still queued. Both are taken since
 * the number last answered, so answering restarts the count and the 24 hours alike.
 */
async function phoneConsents(db: Kysely<DB>, merchantId: string, phones: string[]) {
  const counts = new Map<string, { sent: number; last: Date | null }>();
  if (phones.length === 0) return counts;
  const { rows } = await sql<{ phone: string; n: number; last: Date | null }>`
    SELECT m.to_phone AS phone,
           count(*)::int AS n,
           max(m.sent_at) AS last
      FROM owner_summary_messages m
      LEFT JOIN LATERAL (
        SELECT max(r.answered_at) AS answered FROM owner_summary_recipients r WHERE r.merchant_id = m.merchant_id AND r.phone = m.to_phone
      ) a ON true
     WHERE m.merchant_id = ${merchantId} AND m.kind = 'consent' AND m.to_phone IN (${sql.join(phones)})
       AND m.status = 'sent'
       AND m.created_at > coalesce(a.answered, '-infinity'::timestamptz)
     GROUP BY m.to_phone`.execute(db);
  for (const r of rows) counts.set(r.phone, { sent: Number(r.n), last: r.last ? new Date(r.last) : null });
  return counts;
}

/** The resend state of a phone at a merchant, from the confirmations sent to it (also the lock, ADR-054). */
export async function phoneResendState(db: Kysely<DB>, merchantId: string, phone: string): Promise<ResendState> {
  const count = (await phoneConsents(db, merchantId, [phone])).get(phone);
  return resendState(count?.sent ?? 0, count?.last ?? null);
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

/** On/off and the send time: the owner or `staff.manage` only. */
export async function saveSetting(db: Kysely<DB>, merchantId: string, actor: SummaryActor, setting: SummarySetting, now = new Date()) {
  if (!actor.canManageAll) throw new SummaryError(NOT_ALLOWED);
  const values = { enabled: setting.enabled, send_time: setting.sendTime, updated_by: actor.membershipId, updated_at: now };
  await db
    .insertInto("owner_summary_settings")
    .values({ merchant_id: merchantId, ...values })
    .onConflict((oc) => oc.column("merchant_id").doUpdateSet(values))
    .execute();
}

export async function listRecipients(db: Kysely<DB>, merchantId: string): Promise<SummaryRecipient[]> {
  const rows = await db
    .selectFrom("owner_summary_recipients as r")
    .select(["r.id", "r.name", "r.phone", "r.status", "r.consent_expires_at", "r.answered_at", "r.membership_id", OWNER_NUMBER.as("owner_number")])
    .where("r.merchant_id", "=", merchantId)
    .where("r.removed_at", "is", null)
    .orderBy("r.created_at")
    .execute();
  const counts = await phoneConsents(db, merchantId, [...new Set(rows.map((r) => r.phone))]);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    phone: r.phone,
    status: r.status as SummaryRecipient["status"],
    consentExpiresAt: r.consent_expires_at,
    answeredAt: r.answered_at,
    membershipId: r.membership_id,
    ownerNumber: r.owner_number,
    resend: resendState(counts.get(r.phone)?.sent ?? 0, counts.get(r.phone)?.last ?? null),
  }));
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Adds a number and queues its confirmation message. The number receives nothing else until it agrees.
 * `self` adds the actor's own number, which anyone on the page may do once; any other number needs
 * the owner or `staff.manage`, and may not be a number whose owner declined (only they sign up again).
 */
export async function addRecipient(
  db: Kysely<DB>,
  merchantId: string,
  actor: SummaryActor,
  input: { name: unknown; phone: unknown; self?: boolean },
  now = new Date(),
): Promise<string> {
  const self = input.self === true;
  if (self && !actor.membershipId) throw new SummaryError("Akun ini tidak punya keanggotaan di merchant ini.");
  if (!self && !actor.canManageAll) throw new SummaryError(NOT_ALLOWED);
  const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim().slice(0, self ? 60 : undefined) : "";
  if (!name || name.length > 60) throw new SummaryError("Isi nama penerima, paling panjang 60 huruf.", "name");
  const phone = normalizePhone(typeof input.phone === "string" ? input.phone : null);
  if (!phone) throw new SummaryError("Nomor WhatsApp tidak valid. Contoh: 0812-3456-7890.", "phone");
  return db.transaction().execute(async (trx) => {
    // One writer per merchant at a time, so the limit and the duplicate check hold.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`owner-summary:recipients:${merchantId}`}, 0))`.execute(trx);
    const current = await trx
      .selectFrom("owner_summary_recipients")
      .select(["id", "phone", "membership_id", "status"])
      .where("merchant_id", "=", merchantId)
      .where("removed_at", "is", null)
      .execute();
    if (self && current.some((r) => r.membership_id === actor.membershipId)) {
      throw new SummaryError("Nomor Anda sudah ada di daftar. Hapus dulu kalau mau ganti nomor.", "phone");
    }
    const same = current.find((r) => r.phone === phone);
    if (same) {
      // The owner or a manager may mark a number they added before as their own, under their own name;
      // nobody else may take over a number in the list, since their own number is one they may remove
      // and ask again. A number whose owner declined is never adopted: only that person signs up again.
      if (self && same.membership_id === null && actor.canManageAll && mayAdopt(same)) {
        await trx
          .updateTable("owner_summary_recipients")
          .set({ membership_id: actor.membershipId, name })
          .where("merchant_id", "=", merchantId)
          .where("id", "=", same.id)
          .execute();
        return same.id;
      }
      throw new SummaryError("Nomor ini sudah ada di daftar penerima.", "phone");
    }
    if (current.length >= MAX_RECIPIENTS) throw new SummaryError(`Paling banyak ${MAX_RECIPIENTS} penerima.`, "phone");
    if (!self) {
      const last = await trx
        .selectFrom("owner_summary_recipients")
        .select("status")
        .where("merchant_id", "=", merchantId)
        .where("phone", "=", phone)
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .executeTakeFirst();
      if (last?.status === "declined") {
        throw new SummaryError('Pemilik nomor ini sudah menolak. Nomornya hanya bisa ikut lagi kalau ia sendiri mendaftar lewat "Nomor saya".', "phone");
      }
    }
    // Removing and adding a number again, one's own included, resets neither the 24 hours nor the total.
    const state = await phoneResendState(trx, merchantId, phone);
    if (!state.availableAt) {
      throw new SummaryError(`Nomor ini sudah ${MAX_RESENDS + 1} kali dikirimi konfirmasi tanpa jawaban. Tidak bisa dikirimi lagi.`, "phone");
    }
    if (state.availableAt > now) {
      throw new SummaryError(`Nomor ini baru dikirimi konfirmasi. Bisa ditambahkan lagi ${whenText(state.availableAt, await merchantZone(trx, merchantId))}.`, "phone");
    }
    const row = await trx
      .insertInto("owner_summary_recipients")
      .values({ merchant_id: merchantId, name, phone, added_by: actor.membershipId, membership_id: self ? actor.membershipId : null, created_at: now })
      .returning("id")
      .executeTakeFirstOrThrow();
    await queueConsent(trx, merchantId, row.id, now);
    return row.id;
  });
}

/** Locks a listed recipient for the rest of the transaction, with what the rights rule needs. */
async function lockRecipient(trx: Kysely<DB>, merchantId: string, recipientId: string) {
  const row = await trx
    .selectFrom("owner_summary_recipients as r")
    .select(["r.status", "r.phone", "r.membership_id", OWNER_NUMBER.as("owner_number")])
    .where("r.merchant_id", "=", merchantId)
    .where("r.id", "=", recipientId)
    .where("r.removed_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw new SummaryError("Penerima tidak ditemukan.");
  return { status: row.status as SummaryRecipient["status"], phone: row.phone, membershipId: row.membership_id, ownerNumber: row.owner_number };
}

/**
 * A new confirmation link for a recipient who has not agreed yet (the old one stops working). Someone
 * who declined is asked again only at their own request; anyone else at most once per 24 hours and
 * MAX_RESENDS times. The row lock makes a double click or a second tab wait and then see the first.
 */
export async function resendConsent(db: Kysely<DB>, merchantId: string, actor: SummaryActor, recipientId: string, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await lockRecipient(trx, merchantId, recipientId);
    if (row.status === "active") throw new SummaryError("Penerima ini sudah setuju.");
    if (!recipientRights(actor, row).resend) {
      throw new SummaryError(
        row.status === "declined" ? "Penerima ini sudah menolak. Hanya ia sendiri yang bisa ikut lagi." : "Anda hanya bisa mengirim ulang konfirmasi ke nomor Anda sendiri.",
      );
    }
    const blocked = resendBlockedReason(await phoneResendState(trx, merchantId, row.phone), now, await merchantZone(trx, merchantId));
    if (blocked) throw new SummaryError(blocked);
    await queueConsent(trx, merchantId, recipientId, now);
  });
}
async function queueConsent(trx: Kysely<DB>, merchantId: string, recipientId: string, now: Date) {
  const token = randomBytes(24).toString("base64url");
  const recipient = await trx
    .updateTable("owner_summary_recipients")
    .set({ status: "pending", consent_token_hash: hashToken(token), consent_expires_at: new Date(now.getTime() + CONSENT_DAYS * 86_400_000) })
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
  // Only the newest confirmation may go: an older one still waiting (no template yet, or the tick has
  // not run) is dropped, so a backlog never sends several links when the template arrives.
  await trx
    .updateTable("owner_summary_messages")
    .set({ status: "failed", error: SUPERSEDED_CONSENT })
    .where("merchant_id", "=", merchantId)
    .where("recipient_id", "=", recipientId)
    .where("kind", "=", "consent")
    .where("status", "=", "queued")
    .execute();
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

/**
 * Removes a number: it gets nothing more, and any message still queued for it is dropped. Anyone removes
 * their own number; the owner or `staff.manage` removes others, except an owner's, which only that
 * owner removes.
 */
export async function removeRecipient(db: Kysely<DB>, merchantId: string, actor: SummaryActor, recipientId: string, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await lockRecipient(trx, merchantId, recipientId);
    if (!recipientRights(actor, row).remove) {
      throw new SummaryError(row.ownerNumber ? "Nomor owner hanya bisa dihapus oleh owner itu sendiri." : "Anda hanya bisa menghapus nomor Anda sendiri.");
    }
    await trx
      .updateTable("owner_summary_recipients")
      .set({ removed_at: now, consent_token_hash: null })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", recipientId)
      .execute();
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
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable("owner_summary_recipients")
      .set({ status: accept ? "active" : "declined", answered_at: now, consent_token_hash: null })
      .where("consent_token_hash", "=", hashToken(token))
      .where("consent_expires_at", ">", now)
      .where("removed_at", "is", null)
      .returning(["id", "merchant_id"])
      .executeTakeFirst();
    if (!row) return false;
    // The number has answered, so a confirmation still waiting to go is not sent: after a "no" it would
    // ask again, after a "yes" it is no longer needed, and its link no longer works (review of #251).
    await trx
      .updateTable("owner_summary_messages")
      .set({ status: "failed", error: "Penerima sudah menjawab sebelum pesan terkirim." })
      .where("merchant_id", "=", row.merchant_id)
      .where("recipient_id", "=", row.id)
      .where("kind", "=", "consent")
      .where("status", "=", "queued")
      .execute();
    return true;
  });
}
