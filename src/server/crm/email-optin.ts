import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { EMAIL_CONFIRM_HOURS, EMAIL_PROMO_TEXT_VERSION } from "@/lib/crm/email-optin-text";
import type { EmailSender, TestList } from "./contracts";
import { recordConsent, resolveCustomerId } from "./customers";
import { inTransaction, type CrmConn } from "./db";
import { composeEmail } from "./email-envelope";
import { emailSuppressions } from "./email-suppression";
import { emailIdentity } from "./messaging";
import type { MessageSender } from "./sender";
import { onTestList } from "./test-customers";
import { applyConsentRequest } from "./unsubscribe";

/*
 * Optional email in "Poin saya" with double opt-in (#630 part a, ADR-080). A guest whose number is
 * verified types an email and may tick the promo box. Nothing is attached then: one confirmation email
 * goes out with a link that works once, for EMAIL_CONFIRM_HOURS. Opening the link's page changes
 * nothing; its button attaches the address as a verified identity and records the promo choice as
 * consent (source email_confirm). Without that press there is no email identity and no email consent.
 *
 * The guest's answer never says whether the address belongs to someone else: the request answers the
 * same whether the email went or was skipped (another customer's address, a hard bounce, a test
 * customer's address off the owner's test list, too many requests for the address). Only a SHA-256 of
 * the token is stored. Suppression is never touched here: a confirmed address that complained or
 * bounced still gets no promo.
 */

/** A repeat of the same request inside this window sends nothing new (a double tap, a lost answer). */
export const EMAIL_OPTIN_REPEAT_SECONDS = 60;
/** Confirmation emails one address gets in an hour, whoever asks: stops one inbox being flooded. */
export const EMAIL_OPTIN_ADDRESS_PER_HOUR = 3;

const TOKEN = /^seo_[A-Za-z0-9_-]{43}$/;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export type OptInSkip = "address_taken" | "email_bounced" | "test_customer" | "address_limit" | "send_failed";

/** What the confirmation email needs from outside CRM; the route builds it. */
export interface OptInMail {
  sender: MessageSender;
  /** https origin of the confirmation page (emailPublicBaseUrl). */
  baseUrl: string;
  emailSender: EmailSender;
  /** The owner's test list, read only for a test customer (ADR-079). */
  testList: () => Promise<TestList>;
}

export function confirmLink(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/admin/email/konfirmasi/${token}`;
}

/**
 * Starts a double opt-in for `address` (already normalised). Earlier open requests of the customer stop
 * working. Returns when the link expires; the caller tells the guest to check the inbox in every case.
 */
export async function requestEmailOptIn(
  db: CrmConn,
  input: { merchantId: string; customerId: string; address: string; wantsPromo: boolean; now: Date },
  mail: OptInMail,
): Promise<{ expiresAt: Date; repeat: boolean }> {
  const { merchantId, customerId, address, wantsPromo, now } = input;
  const token = `seo_${randomBytes(32).toString("base64url")}`;
  const planned = await inTransaction(db, async (trx) => {
    // One request at a time per customer, so a double tap cannot send two emails.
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
      return { repeat: true as const, expiresAt: open.expires_at };
    }
    await trx
      .updateTable("crm_email_optins")
      .set({ replaced_at: now })
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("confirmed_at", "is", null)
      .where("replaced_at", "is", null)
      .execute();

    let skipped: OptInSkip | null = null;
    const holder = await trx
      .selectFrom("crm_identities")
      .select("customer_id")
      .where("merchant_id", "=", merchantId)
      .where("kind", "=", "email")
      .where("value", "=", address)
      .executeTakeFirst();
    const holderId = holder ? await resolveCustomerId(trx, merchantId, holder.customer_id) : null;
    const recent = await trx
      .selectFrom("crm_email_optins")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("merchant_id", "=", merchantId)
      .where("address", "=", address)
      .where("skipped_reason", "is", null)
      .where("requested_at", ">", new Date(now.getTime() - 3_600_000))
      .executeTakeFirstOrThrow();
    if (holderId && holderId !== customerId) skipped = "address_taken";
    else if ((await emailSuppressions(trx, merchantId, address)).hardBounce) skipped = "email_bounced";
    else if (customer.is_test && !onTestList(await mail.testList(), "email", address)) skipped = "test_customer";
    else if (Number(recent.n) >= EMAIL_OPTIN_ADDRESS_PER_HOUR) skipped = "address_limit";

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
        token_hash: sha256(token),
        requested_at: now,
        expires_at: expiresAt,
        skipped_reason: skipped,
      })
      .execute();
    return { repeat: false as const, id, expiresAt, skipped };
  });
  if (planned.repeat) return { expiresAt: planned.expiresAt, repeat: true };
  if (!planned.skipped) {
    // Sent after the commit, so a slow provider holds no lock; the row id is the provider's idempotency key.
    const identity = await emailIdentity(db, mail.emailSender, merchantId, customerId);
    const name = identity.senderName;
    const link = confirmLink(mail.baseUrl, token);
    const subject = `Konfirmasi email kamu untuk ${name}`;
    const body = [
      `Kamu menambahkan email ini di Poin saya ${name}. Tekan tombol di bawah untuk mengonfirmasinya.`,
      wantsPromo ? `Setelah dikonfirmasi, kamu menerima promo dan kabar dari ${name} lewat email. Kamu bisa berhenti kapan saja.` : null,
      `Tautan berlaku ${EMAIL_CONFIRM_HOURS} jam: ${link}`,
      "Kalau kamu tidak merasa menambahkan email ini, abaikan saja. Email ini tidak akan terhubung ke akun mana pun.",
    ]
      .filter(Boolean)
      .join("\n\n");
    const built = composeEmail({
      purpose: "transactional",
      subject,
      body,
      identity,
      unsubscribe: null,
      brand: mail.emailSender.brand,
      button: { label: "Konfirmasi email", url: link },
    });
    try {
      const sent = await mail.sender.send({
        id: planned.id,
        channel: "email",
        to: address,
        subject,
        body: built.text,
        purpose: "transactional",
        email: { fromName: name, headers: built.headers, html: built.html },
      });
      await db.updateTable("crm_email_optins").set({ sent_at: new Date(), provider_message_id: sent.providerMessageId.slice(0, 200) }).where("id", "=", planned.id).execute();
    } catch (error) {
      // The guest is told the same as on success and can ask again; the provider log, which holds the link, is not kept.
      await db.updateTable("crm_email_optins").set({ skipped_reason: "send_failed" }).where("id", "=", planned.id).execute();
      console.error(`email confirmation for merchant ${merchantId} was not sent`, error instanceof Error ? error.message : "send failed");
    }
  }
  return { expiresAt: planned.expiresAt, repeat: false };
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
  /** Where an email promo goes: the customer's verified email first, then the newest. */
  address: string | null;
  /** The latest request still waiting for its link, newer than the latest consent change. */
  pending: { address: string; wantsPromo: boolean; requestedAt: Date; expiresAt: Date; expired: boolean; skippedReason: string | null } | null;
  /** The latest email consent row. */
  consent: { granted: boolean; source: string; recordedAt: Date } | null;
}

/** The email status of one customer, for Poin saya (masked by the caller) and Studio. */
export async function emailOptInStatus(db: CrmConn, merchantId: string, customerId: string, now: Date): Promise<EmailOptInStatus> {
  const [identity, consent, request] = await Promise.all([
    db
      .selectFrom("crm_identities")
      .select("value")
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("kind", "=", "email")
      .orderBy(sql`verified_at IS NULL`)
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
      .select(["address", "wants_promo", "requested_at", "expires_at", "skipped_reason"])
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("confirmed_at", "is", null)
      .where("replaced_at", "is", null)
      .orderBy("requested_at", "desc")
      .limit(1)
      .executeTakeFirst(),
  ]);
  const address = identity?.value ?? null;
  const blocked = address ? await emailSuppressions(db, merchantId, address) : null;
  const granted = consent?.granted === true;
  const promo = granted && !blocked?.hardBounce && !blocked?.complaint ? "active" : consent || blocked?.hardBounce || blocked?.complaint ? "stopped" : "none";
  const pending =
    request && (!consent?.recorded_at || request.requested_at > consent.recorded_at)
      ? {
          address: request.address,
          wantsPromo: request.wants_promo,
          requestedAt: request.requested_at,
          expiresAt: request.expires_at,
          expired: request.expires_at <= now,
          skippedReason: request.skipped_reason,
        }
      : null;
  return {
    promo,
    address,
    pending,
    consent: consent ? { granted: Boolean(consent.granted), source: consent.source!, recordedAt: consent.recorded_at! } : null,
  };
}

/** Studio's three states (and none yet): a pending request shows until it is confirmed or promos are on. */
export function emailStatusKind(status: EmailOptInStatus): "active" | "pending" | "stopped" | "none" {
  if (status.promo === "active") return "active";
  if (status.pending) return "pending";
  return status.promo;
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
  studio: "Studio",
  checkout: "checkout",
  kiosk: "kiosk",
  counter: "kasir",
  import: "impor",
};

/** Deletes requests nobody confirmed a day after their link expired; a confirmed one stays as the consent record. */
export async function purgeEmailOptIns(db: CrmConn, now: Date): Promise<number> {
  const result = await db
    .deleteFrom("crm_email_optins")
    .where("confirmed_at", "is", null)
    .where("expires_at", "<", new Date(now.getTime() - 86_400_000))
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}
