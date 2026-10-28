import { createHash, createHmac, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { isEmailAddress } from "@/lib/contact";
import { EMAIL_CONFIRM_HOURS, EMAIL_PROMO_TEXT_VERSION } from "@/lib/crm/email-optin-text";
import type { EmailBrand } from "@/lib/crm/email-html";
import type { EmailSenderLookup, TestList } from "./contracts";
import { recordConsent, resolveCustomerId } from "./customers";
import { inTransaction, type CrmConn } from "./db";
import { CrmError } from "./errors";
import { composeEmail, type EmailIdentity } from "./email-envelope";
import { emailSuppressions } from "./email-suppression";
import { emailIdentity } from "./messaging";
import { ProviderError, type MessageSender } from "./sender";
import { onTestList } from "./test-customers";
import { applyConsentRequest } from "./unsubscribe";

/*
 * Optional email in "Poin saya" with double opt-in (#630 part a, ADR-080). A guest whose number is
 * verified types an email and may tick the promo box. Nothing is attached then: the request is queued and
 * the send job mails one confirmation with a link that works once, for EMAIL_CONFIRM_HOURS. Opening the link's page changes
 * nothing; its button attaches the address as a verified identity and records the promo choice as
 * consent (source email_confirm). Without that press there is no email identity and no email consent.
 *
 * The guest's answer never says whether the address belongs to someone else: the request runs the same
 * queries, sends nothing and answers the same whether the email will go or is held back (another customer's address, a hard bounce, a test
 * customer's address off the owner's test list, too many requests for the address). Only a SHA-256 of
 * the token is stored. Suppression is never touched here: a confirmed address that complained or
 * bounced still gets no promo.
 */

/** A repeat of the same request inside this window queues nothing new (a double tap, a lost answer). */
export const EMAIL_OPTIN_REPEAT_SECONDS = 60;
/** Confirmation emails one address gets in an hour, whoever asks: stops one inbox being flooded. */
export const EMAIL_OPTIN_ADDRESS_PER_HOUR = 3;
/** Send attempts before a confirmation email is given up (`send_failed`); the guest can ask again. */
export const EMAIL_OPTIN_MAX_ATTEMPTS = 3;
/** Unconfirmed requests are kept this long after the link expired, so the page can still say it expired. */
export const EMAIL_OPTIN_KEEP_DAYS = 30;
/** How long a claimed request stays with one sender before another run may take it. */
const SEND_LEASE_MS = 2 * 60_000;

const TOKEN = /^seo_[A-Za-z0-9_-]{43}$/;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export type OptInSkip = "address_taken" | "email_bounced" | "test_customer" | "address_limit" | "send_failed";

/**
 * The link's token for one request, derived from the request id with the CRM signing secret, so the send
 * job can rebuild it while the database keeps only its SHA-256. The label keeps it apart from the
 * unsubscribe tokens signed with the same secret.
 */
export function optInToken(secret: string, requestId: string): string {
  return `seo_${createHmac("sha256", secret).update(`email-optin.v1.${requestId}`).digest("base64url")}`;
}

export function confirmLink(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/admin/email/konfirmasi/${token}`;
}

/**
 * Starts a double opt-in for `address` (already normalised). Earlier open requests of the customer stop
 * working. It never sends: the request row is the send job (`dispatchEmailOptIns`), so a request whose
 * email will go and one held back run the same queries and answer alike. Returns when the link expires;
 * the caller tells the guest to check the inbox in every case.
 */
export async function requestEmailOptIn(
  db: CrmConn,
  input: { merchantId: string; customerId: string; address: string; wantsPromo: boolean; now: Date },
  check: { secret: string; testList: () => Promise<TestList> },
): Promise<{ expiresAt: Date; repeat: boolean }> {
  const { merchantId, customerId, address, wantsPromo, now } = input;
  // The strict check for an address that is mailed; normalizeEmail keeps the looser rule for matching.
  if (!isEmailAddress(address)) throw new CrmError("Alamat email belum benar.", "invalid_input");
  return inTransaction(db, async (trx) => {
    // One request at a time per customer, so a double tap cannot queue two emails.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:${merchantId}:optin:${customerId}`}, 0))`.execute(trx);
    const customer = await trx
      .selectFrom("crm_customers")
      .select(["status", "is_test"])
      .where("merchant_id", "=", merchantId)
      .where("id", "=", customerId)
      .executeTakeFirst();
    if (!customer || customer.status !== "active") throw new Error("email opt-in for a customer who is not active");
    const open = await trx
      .selectFrom("crm_email_optins")
      .select(["id", "address", "wants_promo", "requested_at", "expires_at"])
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("confirmed_at", "is", null)
      .where("replaced_at", "is", null)
      .orderBy("requested_at", "desc")
      .limit(1)
      .executeTakeFirst();
    if (open && open.address === address && open.wants_promo === wantsPromo && now.getTime() - open.requested_at.getTime() < EMAIL_OPTIN_REPEAT_SECONDS * 1000) {
      return { repeat: true, expiresAt: open.expires_at };
    }
    await trx
      .updateTable("crm_email_optins")
      .set({ replaced_at: now })
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("confirmed_at", "is", null)
      .where("replaced_at", "is", null)
      .execute();

    // Every check is read whatever the others say, so no outcome answers sooner than another.
    const holder = await trx
      .selectFrom("crm_identities")
      .select("customer_id")
      .where("merchant_id", "=", merchantId)
      .where("kind", "=", "email")
      .where("value", "=", address)
      .executeTakeFirst();
    // Resolved whether or not someone holds it (the guest's own id stands in), so a free address costs the same read.
    const holderId = await resolveCustomerId(trx, merchantId, holder?.customer_id ?? customerId);
    const recent = await trx
      .selectFrom("crm_email_optins")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("merchant_id", "=", merchantId)
      .where("address", "=", address)
      .where("skipped_reason", "is", null)
      .where("requested_at", ">", new Date(now.getTime() - 3_600_000))
      .executeTakeFirstOrThrow();
    const suppressed = await emailSuppressions(trx, merchantId, address);
    const testList = await check.testList();
    const skipped: OptInSkip | null =
      holder && holderId && holderId !== customerId
        ? "address_taken"
        : suppressed.hardBounce
          ? "email_bounced"
          : customer.is_test && !onTestList(testList, "email", address)
            ? "test_customer"
            : Number(recent.n) >= EMAIL_OPTIN_ADDRESS_PER_HOUR
              ? "address_limit"
              : null;

    const id = randomUUID();
    const expiresAt = new Date(now.getTime() + EMAIL_CONFIRM_HOURS * 3_600_000);
    await trx
      .insertInto("crm_email_optins")
      .values({
        id,
        merchant_id: merchantId,
        customer_id: customerId,
        address,
        wants_promo: wantsPromo,
        text_version: EMAIL_PROMO_TEXT_VERSION,
        source: "poin_saya",
        token_hash: sha256(optInToken(check.secret, id)),
        requested_at: now,
        expires_at: expiresAt,
        send_after: now,
        skipped_reason: skipped,
      })
      .execute();
    return { repeat: false, expiresAt };
  });
}

/** What the send job needs from outside CRM; the tick and the request route build it. */
export interface OptInDispatch {
  sender: MessageSender | null;
  emailSender: EmailSenderLookup;
  /** https origin of the confirmation page (emailPublicBaseUrl). */
  baseUrl: string | null;
  /** CRM_UNSUBSCRIBE_SECRET (unsubscribeSecret). */
  secret: string | null;
}

/** The confirmation email for one request. The HTML shows the button, never the long link; the text part needs it. */
export function optInEmail(input: { name: string; wantsPromo: boolean; link: string; identity: EmailIdentity; brand: EmailBrand | null | undefined }) {
  const { name } = input;
  const subject = `Konfirmasi email kamu untuk ${name}`;
  const body = [
    `Kamu menambahkan email ini di Poin saya ${name}. Tekan tombol di bawah untuk mengonfirmasinya.`,
    input.wantsPromo ? `Setelah dikonfirmasi, kamu menerima promo dan kabar dari ${name} lewat email. Kamu bisa berhenti kapan saja.` : null,
    `Tautan berlaku ${EMAIL_CONFIRM_HOURS} jam.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const built = composeEmail({
    purpose: "transactional",
    subject,
    body,
    identity: input.identity,
    unsubscribe: null,
    brand: input.brand,
    button: { label: "Konfirmasi email", url: input.link, fallback: "Tombol tidak bisa ditekan? Buka tautan konfirmasi" },
    reason: `Email ini dikirim karena alamat ini ditambahkan di Poin saya ${name}. Kalau bukan kamu yang minta, abaikan email ini. Tidak ada yang berubah.`,
  });
  return { subject, ...built };
}

/**
 * Sends the confirmation emails that are due: not held back, not sent, still open and unexpired. Rows are
 * claimed with SKIP LOCKED and a lease, so the tick and the request's after-response nudge never take one
 * together; the request id is also the provider's idempotency key. A failed send is retried with backoff
 * and marked `send_failed` after EMAIL_OPTIN_MAX_ATTEMPTS. A guest's request nudges only its own
 * merchant's rows (`merchantId`); the tick sends every merchant's.
 */
export async function dispatchEmailOptIns(
  db: CrmConn,
  deps: OptInDispatch,
  now: Date,
  scope: { merchantId?: string; limit?: number } = {},
): Promise<{ sent: number; failed: number }> {
  const { merchantId, limit = 50 } = scope;
  const { sender, baseUrl, secret } = deps;
  if (!sender?.channels.includes("email") || !baseUrl || !secret) return { sent: 0, failed: 0 };
  const due = await inTransaction(db, async (trx) => {
    const rows = await trx
      .selectFrom("crm_email_optins")
      .select(["id", "merchant_id", "customer_id", "address", "wants_promo", "attempts"])
      .where("sent_at", "is", null)
      .where("skipped_reason", "is", null)
      .where("confirmed_at", "is", null)
      .where("replaced_at", "is", null)
      .where("expires_at", ">", now)
      .where("send_after", "<=", now)
      .$if(merchantId !== undefined, (query) => query.where("merchant_id", "=", merchantId!))
      .orderBy("send_after")
      .limit(limit)
      .forUpdate()
      .skipLocked()
      .execute();
    if (rows.length) {
      await trx
        .updateTable("crm_email_optins")
        .set({ send_after: new Date(now.getTime() + SEND_LEASE_MS) })
        .where("id", "in", rows.map((r) => r.id))
        .execute();
    }
    return rows;
  });
  let sent = 0;
  let failed = 0;
  for (const row of due) {
    try {
      const info = await deps.emailSender(row.merchant_id);
      const identity = await emailIdentity(db, info, row.merchant_id, row.customer_id);
      const email = optInEmail({ name: identity.senderName, wantsPromo: row.wants_promo, link: confirmLink(baseUrl, optInToken(secret, row.id)), identity, brand: info.brand });
      const result = await sender.send({
        id: row.id,
        channel: "email",
        to: row.address,
        subject: email.subject,
        body: email.text,
        purpose: "transactional",
        email: { fromName: identity.senderName, headers: email.headers, html: email.html },
      });
      await db
        .updateTable("crm_email_optins")
        .set({ sent_at: now, attempts: row.attempts + 1, provider_message_id: result.providerMessageId.slice(0, 200) })
        .where("id", "=", row.id)
        .execute();
      sent++;
    } catch (error) {
      // The provider log holds the link, so it is not kept; only the attempt and the outcome are.
      const attempts = row.attempts + 1;
      const giveUp = attempts >= EMAIL_OPTIN_MAX_ATTEMPTS || (error instanceof ProviderError && !error.retryable);
      await db
        .updateTable("crm_email_optins")
        .set({ attempts, send_after: new Date(now.getTime() + 2 ** attempts * 60_000), ...(giveUp ? { skipped_reason: "send_failed" as const } : {}) })
        .where("id", "=", row.id)
        .execute();
      if (giveUp) {
        failed++;
        console.error(`email confirmation for merchant ${row.merchant_id} was not sent`, error instanceof Error ? error.message : "send failed");
      }
    }
  }
  return { sent, failed };
}

export type OptInLinkState = "ready" | "confirmed" | "expired" | "replaced" | "invalid" | "address_taken";

export interface OptInLink {
  state: OptInLinkState;
  merchantId: string | null;
  wantsPromo: boolean;
  /** After a confirmation: promos stay off because the address complained or bounced earlier. */
  blocked: "complaint" | "bounced" | null;
}

const INVALID: OptInLink = { state: "invalid", merchantId: null, wantsPromo: false, blocked: null };

async function rowFor(db: CrmConn, token: string) {
  if (!TOKEN.test(token)) return null;
  return db
    .selectFrom("crm_email_optins")
    .selectAll()
    .where("token_hash", "=", sha256(token))
    .executeTakeFirst();
}

function stateOf(row: { confirmed_at: Date | null; replaced_at: Date | null; expires_at: Date }, now: Date): OptInLinkState {
  if (row.confirmed_at) return "confirmed";
  if (row.replaced_at) return "replaced";
  if (row.expires_at <= now) return "expired";
  return "ready";
}

/** What the confirmation page shows before the button is pressed. Reading changes nothing (link scanners open every link). */
export async function emailOptInLink(db: CrmConn, token: string, now: Date): Promise<OptInLink> {
  const row = await rowFor(db, token);
  if (!row) return INVALID;
  if (!(await resolveCustomerId(db, row.merchant_id, row.customer_id))) return INVALID;
  return { state: stateOf(row, now), merchantId: row.merchant_id, wantsPromo: row.wants_promo, blocked: null };
}

/**
 * The button on the confirmation page. Works once: a link already used, replaced by a newer request or
 * past its time changes nothing, so an old link can never give back a consent the guest withdrew later.
 * Attaches the address as a verified email of the customer and records the promo choice. It never
 * touches WhatsApp consent or the suppression list.
 */
export async function confirmEmailOptIn(db: CrmConn, token: string, now: Date): Promise<OptInLink> {
  if (!TOKEN.test(token)) return INVALID;
  return inTransaction(db, async (trx) => {
    const row = await trx.selectFrom("crm_email_optins").selectAll().where("token_hash", "=", sha256(token)).forUpdate().executeTakeFirst();
    if (!row) return INVALID;
    const base = { merchantId: row.merchant_id, wantsPromo: row.wants_promo, blocked: null };
    const state = stateOf(row, now);
    if (state !== "ready") return { ...base, state };
    const merchantId = row.merchant_id;
    const customerId = await resolveCustomerId(trx, merchantId, row.customer_id);
    if (!customerId) return INVALID;
    // The same lock as identifyCustomer and addTestCustomer, so an order with this email cannot slip in between.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:${merchantId}:email:${row.address}`}, 0))`.execute(trx);
    const holder = await trx
      .selectFrom("crm_identities")
      .select(["id", "customer_id"])
      .where("merchant_id", "=", merchantId)
      .where("kind", "=", "email")
      .where("value", "=", row.address)
      .executeTakeFirst();
    const holderId = holder ? await resolveCustomerId(trx, merchantId, holder.customer_id) : null;
    if (holder && holderId !== customerId) {
      // Taken since the request, or never sent: the address stays with its customer. Only the inbox's owner reads this.
      await trx.updateTable("crm_email_optins").set({ skipped_reason: "address_taken" }).where("id", "=", row.id).execute();
      return { ...base, state: "address_taken" };
    }
    if (holder) {
      await trx.updateTable("crm_identities").set({ verified_at: now }).where("id", "=", holder.id).where("verified_at", "is", null).execute();
    } else {
      await trx.insertInto("crm_identities").values({ merchant_id: merchantId, customer_id: customerId, kind: "email", value: row.address, verified_at: now, created_at: now }).execute();
    }
    // The newest confirmed address is where promos go, so a confirmation without the box ticked turns them off.
    const current = await trx
      .selectFrom("crm_current_consents")
      .select("granted")
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("channel", "=", "email")
      .where("purpose", "=", "marketing")
      .executeTakeFirst();
    if (row.wants_promo || current?.granted) await recordConsent(trx, merchantId, customerId, "email", row.wants_promo, "email_confirm", null, now);
    await trx.updateTable("crm_email_optins").set({ confirmed_at: now }).where("id", "=", row.id).execute();
    const found = await emailSuppressions(trx, merchantId, row.address);
    return { ...base, state: "confirmed", blocked: found.hardBounce ? "bounced" : found.complaint ? "complaint" : null };
  });
}

/** "Berhenti terima promo email" in Poin saya: withdraws email promo consent, logged like an unsubscribe. */
export async function stopEmailPromo(db: CrmConn, merchantId: string, customerId: string, now: Date): Promise<void> {
  await inTransaction(db, (trx) => applyConsentRequest(trx, { merchantId, customerId, channel: "email", action: "withdraw", via: "poin_saya", now }));
}

export interface EmailOptInStatus {
  /** Email promos now: consent given and the address they go to is not suppressed. */
  promo: "active" | "stopped" | "none";
  /** Where an email promo goes: the customer's newest confirmed email first, then the newest. */
  address: string | null;
  /**
   * Email promo consent is on, but the address is one the guest never confirmed (consent recorded in
   * Studio or at checkout before ADR-080): no promo goes until they confirm it in Poin saya (ADR-082).
   */
  unconfirmed: boolean;
  /** The latest request still waiting for its link, newer than the latest consent change. */
  pending: { address: string; wantsPromo: boolean; requestedAt: Date; expiresAt: Date; expired: boolean; skippedReason: string | null; sentAt: Date | null } | null;
  /** The latest email consent row. */
  consent: { granted: boolean; source: string; recordedAt: Date } | null;
}

/** The email status of one customer, for Poin saya (masked by the caller) and Studio. */
export async function emailOptInStatus(db: CrmConn, merchantId: string, customerId: string, now: Date): Promise<EmailOptInStatus> {
  const [identity, consent, request, customer] = await Promise.all([
    db
      .selectFrom("crm_identities")
      .select(["value", "verified_at"])
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("kind", "=", "email")
      .orderBy(sql`verified_at IS NULL`)
      .orderBy("verified_at", "desc")
      .orderBy("created_at", "desc")
      .executeTakeFirst(),
    db
      .selectFrom("crm_current_consents")
      .select(["granted", "source", "recorded_at"])
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("channel", "=", "email")
      .where("purpose", "=", "marketing")
      .executeTakeFirst(),
    db
      .selectFrom("crm_email_optins")
      .select(["address", "wants_promo", "requested_at", "expires_at", "skipped_reason", "sent_at"])
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("confirmed_at", "is", null)
      .where("replaced_at", "is", null)
      .orderBy("requested_at", "desc")
      .limit(1)
      .executeTakeFirst(),
    db.selectFrom("crm_customers").select("is_test").where("merchant_id", "=", merchantId).where("id", "=", customerId).executeTakeFirst(),
  ]);
  const address = identity?.value ?? null;
  const blocked = address ? await emailSuppressions(db, merchantId, address) : null;
  const granted = consent?.granted === true;
  // A test customer's address is the owner's own, held to the owner's test list at delivery (ADR-079).
  const unconfirmed = granted && Boolean(identity) && !identity!.verified_at && !customer?.is_test;
  const promo = granted && !unconfirmed && !blocked?.hardBounce && !blocked?.complaint ? "active" : unconfirmed ? "none" : consent || blocked?.hardBounce || blocked?.complaint ? "stopped" : "none";
  const pending =
    request && (!consent?.recorded_at || request.requested_at > consent.recorded_at)
      ? {
          address: request.address,
          wantsPromo: request.wants_promo,
          requestedAt: request.requested_at,
          expiresAt: request.expires_at,
          expired: request.expires_at <= now,
          skippedReason: request.skipped_reason,
          sentAt: request.sent_at,
        }
      : null;
  return {
    promo,
    address,
    unconfirmed,
    pending,
    consent: consent ? { granted: Boolean(consent.granted), source: consent.source!, recordedAt: consent.recorded_at! } : null,
  };
}

export type EmailStatusKind = "active" | "pending" | "stopped" | "linked" | "none";

/**
 * Studio's states: Aktif, Belum dikonfirmasi, Berhenti, and "Email terhubung" for an address confirmed
 * without the promo box (never asked for promos, so nothing stopped). A pending request shows until it is
 * confirmed or promos are on.
 */
export function emailStatusKind(status: EmailOptInStatus): EmailStatusKind {
  if (status.promo === "active") return "active";
  if (status.pending || status.unconfirmed) return "pending";
  if (status.promo === "stopped") return "stopped";
  return status.address ? "linked" : "none";
}

export const EMAIL_STATUS_LABELS: Record<EmailStatusKind, { label: string; tone: "good" | "warn" | "bad" | "" }> = {
  active: { label: "Aktif", tone: "good" },
  pending: { label: "Belum dikonfirmasi", tone: "warn" },
  stopped: { label: "Berhenti", tone: "bad" },
  linked: { label: "Email terhubung", tone: "" },
  none: { label: "Belum ada izin", tone: "" },
};

/** The line under Studio's email chip. `show` masks the address for staff who may not see it in full. */
export function emailStatusNote(
  status: EmailOptInStatus,
  fmt: { show: (address: string) => string; date: (at: Date) => string; dateTime: (at: Date) => string },
): string {
  const kind = emailStatusKind(status);
  const { pending, consent } = status;
  if (kind === "pending" && pending) {
    return [
      fmt.show(pending.address),
      pending.expired ? `tautan kedaluwarsa ${fmt.dateTime(pending.expiresAt)}` : `tautan berlaku sampai ${fmt.dateTime(pending.expiresAt)}`,
      pending.skippedReason
        ? `email konfirmasi tidak dikirim: ${OPTIN_SKIP_LABELS[pending.skippedReason as OptInSkip] ?? pending.skippedReason}`
        : pending.sentAt
          ? null
          : "email konfirmasi menunggu dikirim",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (status.unconfirmed && consent && status.address) {
    return `${fmt.show(status.address)} · setuju ${fmt.date(consent.recordedAt)} lewat ${CONSENT_SOURCE_LABELS[consent.source] ?? consent.source} · email belum dikonfirmasi, jadi promo email belum dikirim. Tamu bisa mengonfirmasi lewat Poin saya`;
  }
  const blockedLine = kind === "stopped" && (!consent || consent.granted) ? "alamat menolak email atau menandai spam" : null;
  if (consent) {
    return [
      status.address ? fmt.show(status.address) : null,
      `${consent.granted ? "setuju" : "berhenti"} ${fmt.date(consent.recordedAt)} lewat ${CONSENT_SOURCE_LABELS[consent.source] ?? consent.source}`,
      blockedLine,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (kind === "linked" && status.address) return `${fmt.show(status.address)} · email terhubung, promo email tidak dipilih`;
  return blockedLine ?? "Tamu bisa mengisi email dan memilih mau terima promo di Poin saya";
}

/** Studio's words for why a confirmation email did not go (staff may see this; the guest never does). */
export const OPTIN_SKIP_LABELS: Record<OptInSkip, string> = {
  address_taken: "email dipakai pelanggan lain",
  email_bounced: "alamat pernah menolak email",
  test_customer: "alamat tidak ada di daftar uji",
  address_limit: "terlalu sering diminta dalam satu jam",
  send_failed: "gagal terkirim, tamu bisa minta lagi",
};

/** How an email consent was recorded, in Studio's words. */
export const CONSENT_SOURCE_LABELS: Record<string, string> = {
  email_confirm: "konfirmasi email dari Poin saya",
  unsubscribe: "berhenti langganan",
  poin_saya: "berhenti dari Poin saya",
  studio: "Studio",
  checkout: "checkout",
  kiosk: "kiosk",
  counter: "kasir",
  import: "impor",
};

/** Deletes requests nobody confirmed EMAIL_OPTIN_KEEP_DAYS after their link expired; a confirmed one stays as the consent record. */
export async function purgeEmailOptIns(db: CrmConn, now: Date): Promise<number> {
  const result = await db
    .deleteFrom("crm_email_optins")
    .where("confirmed_at", "is", null)
    .where("expires_at", "<", new Date(now.getTime() - EMAIL_OPTIN_KEEP_DAYS * 86_400_000))
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}
