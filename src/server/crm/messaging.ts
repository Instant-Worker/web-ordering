import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { maskEmail, maskName, maskStaffPhone } from "./contact";
import { sql } from "kysely";
import { NO_REWARD_SENTENCE, formatDateId, rewardSummary, voucherVariables } from "@/lib/crm/reward-sentence";
import { emptyWithoutVoucher, fillMessage, firstNameOrKak } from "@/lib/crm/fill-message";
import { outgoingPromoSubject, promoSubjectError, replacedSubjectReason } from "@/lib/crm/style-text";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { effectiveStyleText, ensureStyleTemplate, findStyle } from "./styles";
import type { EmailSender, EmailSenderLookup, SenderNames, SenderNamesLookup, TestListLookup } from "./contracts";
import { EMAIL_BUDGET_WAIT, emailAllowed, emailBudget, emailsSentToday, nextUtcDay } from "./email-budget";
import { composeEmail, emailPublicBaseUrl, unsubscribeLinks, type EmailIdentity } from "./email-envelope";
import type { EmailReward } from "@/lib/crm/email-html";
import { receiptDetailError, type ReceiptDetail } from "@/lib/crm/receipt-detail";
import { emailBlockedReason } from "./email-suppression";
import { pausedEmailPromoMerchants } from "./email-pause";
import type { SuppressedReason } from "./suppressed-reasons";
import { PROMO_REPLY_WINDOW_DAYS, wroteFirst } from "./wa-sender-state";
import { CrmError } from "./errors";
import { PROMO_NO_VOUCHER_DAYS } from "@/lib/crm/promo-copy";
import { CRM_TIME_ZONE, localDate } from "./time";
import { ACCOUNT_TRIGGERS, AUTOMATION_SEND_BY, type AutomationSendBy, type AutomationTrigger } from "@/lib/crm/send-by";
import { getSegment, refreshSegment } from "./segments";
import { drawHoldout, eligibleCustomerIds } from "./holdout";
import { senderNameFor, senderNameForCustomer, UNKNOWN_SENDER_NAME } from "./sender-names";
import { ProviderError, ProviderNotConfigured, type MessageChannel, type MessageSender, type OutgoingMessage, type ProviderLog, type SendResult } from "./sender";
import { senderModes } from "./providers";
import { OpenWaSessionDown, openWaConfig } from "./providers/openwa";
import type { HttpTransport } from "./providers/http";
import { PROMO_PAUSED } from "@/lib/crm/promo-texts";
import { ownGuard, chooseSender, type Chosen } from "@/server/whatsapp/choose-sender";
import { ownNumberUp, sharedChannelRow, upOwnChannels } from "@/server/whatsapp/channels";
import { inSendHours, nextSendStart, waGuardConfig, withStopLine } from "./wa-guard";
import { branchZones, promoTurnAllowed, recordWhatsAppOutcome, returnPromoTurn, takePromoTurn, type PromoScope, type WhatsAppGuard } from "./wa-sender-state";
import { signUnsubscribeToken } from "./unsubscribe-token";
import { getVoucherProgram, issueVoucher, type VoucherReason } from "./vouchers";
import { notTestCustomer, onTestList } from "./test-customers";

/**
 * WhatsApp and email for CRM: templates, one-off campaigns to a segment, and automations that fire
 * on a customer's own events. CRM decides who gets what and records it in crm_messages; a
 * MessageSender delivers it (./sender, adapters in ./providers). A channel with no sender keeps its
 * messages queued.
 */

export type { MessageChannel } from "./sender";
export type MessagePurpose = "transactional" | "marketing";
export type { AutomationTrigger } from "@/lib/crm/send-by";

// Dates in messages and "today" for birthdays use Indonesian western time until stores carry a zone into CRM.
export { CRM_TIME_ZONE, localDate };

export const TEMPLATE_VARIABLES = [
  { key: "nama", label: "Nama depan pelanggan", example: "Rani" },
  { key: "poin", label: "Saldo poin", example: "1.250" },
  { key: "tier", label: "Nama level", example: "Silver" },
  { key: "kode_voucher", label: "Kode voucher", example: "K7PQ-3XMA" },
  { key: "nilai_voucher", label: "Nilai voucher", example: "Rp25.000" },
  { key: "berlaku_sampai", label: "Voucher atau poin berlaku sampai", example: "12 Oktober 2026" },
  { key: "poin_hangus", label: "Poin yang akan hangus", example: "300" },
  // Message styles (#400, ADR-069): who the message is from, and the reward as one sentence.
  { key: "cabang", label: "Nama pengirim: cabang, merchant, atau brand", example: "Nostro Cafe" },
  { key: "hadiah", label: "Kalimat hadiah, atau ajakan bila tanpa hadiah", example: "Gunakan kode K7PQ-3XMA untuk potongan Rp10.000 sampai 12 Oktober 2026" },
  // WhatsApp receipts (#402): the order, its total and the page that shows it.
  { key: "no_pesanan", label: "Nomor pesanan / bill meja", example: "A-012 / Meja 1, 3 kali pesan" },
  { key: "total", label: "Total pesanan", example: "Rp40.000" },
  { key: "link", label: "Link ke struk", example: "https://order.example.com/order/nostro-cafe/s/…" },
] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number]["key"];
const VARIABLE_KEYS = new Set<string>(TEMPLATE_VARIABLES.map((v) => v.key));
const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;

export function templateVariables(body: string): string[] {
  return [...new Set([...body.matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

/** Fills {{placeholders}}. A variable with no value becomes empty rather than leaking braces to a customer. */
/** The text with its variables filled; a voucher variable without a voucher is taken out (#584). */
export function renderTemplate(body: string, vars: Partial<Record<TemplateVariable, string>>): string {
  return fillMessage(body, vars);
}

// {{hadiah}}: one pure module, so the promo screen's preview and the sent message use the same words.
export { NO_REWARD_SENTENCE, formatDateId, rewardSentence, voucherVariables } from "@/lib/crm/reward-sentence";

// ---------------------------------------------------------------- Sender

export { PROMO_STOP_LINE, withStopLine } from "./wa-guard";

export { ChannelSender, FakeMessageSender, ProviderError, ProviderNotConfigured } from "./sender";
export type { MessageSender, OutgoingMessage, ProviderLog, SendResult } from "./sender";
export { configuredSender, otpSendingAvailable, senderModes, whatsAppProvider, type SenderMode, type WhatsAppProvider } from "./providers";

// ---------------------------------------------------------------- Templates

export interface Template {
  id: string;
  name: string;
  channel: MessageChannel;
  purpose: MessagePurpose;
  subject: string | null;
  body: string;
  /** The provider's template for this one, for a row written while an approved-template provider existed. */
  providerTemplateName: string | null;
  /** The variables, in order, that fill a numbered provider template's body parameters. */
  providerVariables: string[] | null;
  approvalStatus: "draft" | "pending" | "approved" | "rejected";
  /** The message style this row belongs to (#539); null for the merchant's own template. */
  styleKey?: string | null;
}

/**
 * What a template form saves. The provider fields are the technical admin's (platform WhatsApp set-up,
 * #400): left out, as Studio's own form does, they stay as they are, except that a WhatsApp body that
 * changes drops them, since the approved template no longer matches the text.
 */
export type TemplateInput = Omit<Template, "id" | "approvalStatus" | "providerVariables" | "providerTemplateName"> & {
  providerTemplateName?: string | null;
  providerVariables?: string[] | null;
};

/** The most variables a provider template's body takes here. */
const MAX_PROVIDER_VARIABLES = 10;

export function validateTemplate(input: TemplateInput): void {
  if (!input.name.trim() || input.name.trim().length > 80) throw new CrmError("Nama isi pesan wajib diisi, maksimal 80 karakter.");
  if (!["whatsapp", "email"].includes(input.channel)) throw new CrmError("Pilih WhatsApp atau email.");
  if (!["transactional", "marketing"].includes(input.purpose)) throw new CrmError("Pilih tujuan isi pesan.");
  if (!input.body.trim()) throw new CrmError("Isi pesan wajib diisi.");
  if (input.body.length > 1024) throw new CrmError("Isi pesan maksimal 1.024 karakter.");
  if (emptyWithoutVoucher(input.body)) throw new CrmError("Tambahkan kata selain kode, nilai, dan tanggal voucher: promo tanpa voucher dikirim tanpa ketiganya.");
  if (input.channel === "email" && !input.subject?.trim()) throw new CrmError("Email perlu subjek.");
  // An email promo's subject names no reward, discount or "gratis" (PM CRM, 20 Oct; guarded again at send).
  if (input.channel === "email" && input.purpose === "marketing") {
    const refused = promoSubjectError(input.subject);
    if (refused) throw new CrmError(refused);
  }
  const unknown = templateVariables(`${input.subject ?? ""} ${input.body}`).filter((key) => !VARIABLE_KEYS.has(key));
  if (unknown.length) throw new CrmError(`Variabel tidak dikenal: ${unknown.map((k) => `{{${k}}}`).join(", ")}.`);
  if ((input.providerTemplateName?.trim().length ?? 0) > 80) throw new CrmError("ID atau nama pesan di penyedia WhatsApp maksimal 80 karakter.");
  const order = input.providerVariables ?? [];
  if (order.length > MAX_PROVIDER_VARIABLES) throw new CrmError(`Urutan variabel maksimal ${MAX_PROVIDER_VARIABLES}.`);
  const unknownOrder = order.filter((key) => !VARIABLE_KEYS.has(key));
  if (unknownOrder.length) throw new CrmError(`Urutan variabel memuat variabel yang tidak dikenal: ${unknownOrder.join(", ")}.`);
  if (new Set(order).size !== order.length) throw new CrmError("Urutan variabel tidak boleh memuat variabel yang sama dua kali.");
}

const templateColumns = [
  "id",
  "name",
  "channel",
  "purpose",
  "subject",
  "body",
  "provider_template_name",
  "provider_variables",
  "approval_status",
  "style_key",
  "body_edited_at",
] as const;

type TemplateRow = {
  id: string;
  name: string;
  channel: string;
  purpose: string;
  subject: string | null;
  body: string;
  provider_template_name: string | null;
  provider_variables: string[] | null;
  approval_status: string;
  style_key: string | null;
  body_edited_at: Date | null;
};

/** A style row reads its effective text: the merchant's words, the approved words, or the current default (#539). */
function toTemplate(row: TemplateRow): Template {
  const text = effectiveStyleText(row);
  return {
    id: row.id,
    name: row.name,
    channel: row.channel as MessageChannel,
    purpose: row.purpose as MessagePurpose,
    subject: text.subject,
    body: text.body,
    providerTemplateName: row.provider_template_name,
    providerVariables: row.provider_variables,
    approvalStatus: row.approval_status as Template["approvalStatus"],
    styleKey: row.style_key,
  };
}

/** The merchant's own templates. Message styles (styles.ts) are not listed: their text is fixed. */
export async function listTemplates(db: CrmConn, merchantId: string): Promise<Template[]> {
  const rows = await db
    .selectFrom("crm_message_templates")
    .select(templateColumns)
    .where("merchant_id", "=", merchantId)
    .where("style_key", "is", null)
    .orderBy("name")
    .execute();
  return rows.map(toTemplate);
}

export async function getTemplate(db: CrmConn, merchantId: string, id: string): Promise<Template | null> {
  const row = await db
    .selectFrom("crm_message_templates")
    .select(templateColumns)
    .where("merchant_id", "=", merchantId)
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? toTemplate(row) : null;
}

export async function saveTemplate(db: CrmConn, merchantId: string, id: string | null, input: TemplateInput, now = new Date()): Promise<string> {
  validateTemplate(input);
  const body = input.body.trim();
  const provider =
    input.providerTemplateName === undefined
      ? null
      : {
          provider_template_name: input.channel === "whatsapp" ? input.providerTemplateName?.trim() || null : null,
          provider_variables: input.channel === "whatsapp" && input.providerVariables?.length ? input.providerVariables : null,
        };
  const values = {
    name: input.name.trim(),
    channel: input.channel,
    purpose: input.purpose,
    subject: input.channel === "email" ? input.subject!.trim() : null,
    body,
  };
  if (id) {
    // A message style's text is edited in Isi pesan (saveStyleText in styles.ts), not here.
    const before = await db
      .selectFrom("crm_message_templates")
      .select(["body", "channel"])
      .where("merchant_id", "=", merchantId)
      .where("id", "=", id)
      .where("style_key", "is", null)
      .executeTakeFirst();
    if (!before) throw new CrmError("Isi pesan tidak ditemukan.", "not_found");
    const unmatched = input.channel !== "whatsapp" || before.channel !== "whatsapp" || before.body !== body;
    const row = await db
      .updateTable("crm_message_templates")
      .set({
        ...values,
        ...(provider ?? (unmatched ? { provider_template_name: null, provider_variables: null } : {})),
        updated_at: now,
      })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", id)
      .where("style_key", "is", null)
      .returning("id")
      .executeTakeFirst();
    if (!row) throw new CrmError("Isi pesan tidak ditemukan.", "not_found");
    return row.id;
  }
  const row = await db
    .insertInto("crm_message_templates")
    .values({ merchant_id: merchantId, ...values, ...(provider ?? {}) })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

// ---------------------------------------------------------------- Queueing one message

interface EnqueueInput {
  merchantId: string;
  customerId: string;
  template: Template;
  dedupeKey: string;
  now: Date;
  campaignId?: string | null;
  automationId?: string | null;
  voucherProgramId?: string | null;
  voucherReason?: VoucherReason;
  holdout?: boolean;
  extraVars?: Partial<Record<TemplateVariable, string>>;
  /** The merchant's promo cap in days, when the caller already read it; otherwise read here. */
  promoCapDays?: number;
  /**
   * Not subject to the promo cap although it is a marketing message: the birthday greeting. It is
   * sent once a year under a year key, so a promo in the week before would otherwise cost the whole
   * year's greeting (#412 review). The cap protects guests from promos, not from their greeting.
   */
  skipPromoCap?: boolean;
  /** Who the message is from ({{cabang}}): one name, or the merchant's names by store (ADR-069). */
  sender?: string | SenderNames;
  /**
   * The address this message goes to instead of the customer's own: a receipt goes to the number
   * typed for that order (#402), which may not be the customer's verified one.
   */
  toAddress?: string;
  /** Due earlier than `now`, so it is taken ahead of the rows queued with it: a test copy (ADR-079). */
  sendAfter?: Date;
  /**
   * Lines added under a struk's text (ADR-091, part e): "Balas POIN untuk cek poin." and the request for
   * promo consent. Neither is a promo (no reward, no gain). `consentAsk` is recorded on the row so a YA
   * can be matched to the struk that asked.
   */
  receiptLines?: { check?: "points" | "stamps"; consentAsk?: boolean };
  /**
   * The voucher the guest's other message of the same "WhatsApp dan email" promo already carries: this
   * message shows that code instead of issuing a second one (#540, ADR-088).
   */
  reuseVoucherId?: string | null;
  /** A struk email's detail, stored with the row and drawn at send time (0127). */
  receipt?: ReceiptDetail;
}

/** The cap a merchant without a saved programme gets (ADR-069). */
export const DEFAULT_PROMO_CAP_DAYS = 7;

/** How many days must pass between two promos to one customer; 0 means no cap (ADR-069). */
export async function promoCapDays(db: CrmConn, merchantId: string): Promise<number> {
  const row = await db.selectFrom("crm_programs").select("promo_cap_days").where("merchant_id", "=", merchantId).executeTakeFirst();
  return row ? row.promo_cap_days : DEFAULT_PROMO_CAP_DAYS;
}

/**
 * True when the customer already has a promo queued or sent within the cap. Promos held back for a
 * control group, suppressed or failed do not count: the customer never received them.
 */
export async function hadRecentPromo(db: CrmConn, merchantId: string, customerId: string, days: number, now: Date, exceptCampaignId?: string | null): Promise<boolean> {
  if (days <= 0) return false;
  const recent = await db
    .selectFrom("crm_messages")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("purpose", "=", "marketing")
    .where("status", "in", ["queued", "sent", "delivered", "read"])
    .where("created_at", ">", new Date(now.getTime() - days * 86_400_000))
    // "WhatsApp dan email" is one promo: its two messages to a guest never cap each other (#540, ADR-088).
    .$if(Boolean(exceptCampaignId), (q) => q.where(sql<boolean>`campaign_id IS DISTINCT FROM ${exceptCampaignId}`))
    .executeTakeFirst();
  return Boolean(recent);
}

/**
 * Whether a message needs the guest's promo consent on its channel: every promo, and every automatic
 * email. An automatic email goes only to a confirmed address with email promo consent, keeps the promo
 * send hours, subject rule and pause, and carries the unsubscribe footer (#540, ADR-084). Its purpose
 * stays as it is, so an account message by email is still not counted as a promo.
 */
export function needsPromoConsent(message: { channel: string; purpose: string; automation_id?: string | null }): boolean {
  return message.purpose === "marketing" || (message.channel === "email" && Boolean(message.automation_id));
}

export type EnqueueOutcome = "queued" | "holdout" | "suppressed" | "duplicate";

/**
 * Puts a failed transactional message back in the queue, as it is: same row, same text and address,
 * due now, attempts reset (the cashier's struk retry, review 5600712399). Only when the checks
 * `enqueueMessage` makes would still let it go (Hermes, review 5601641416): the row keeps its address
 * and text (an erasure blanks both), its guest is active, its template approved, and for email the
 * address is not blocked. Otherwise nothing changes and the answer is "blocked"; the caller asks CRM
 * again from the start, so CRM's own rules give the answer. Marketing is never requeued this way.
 */
export async function requeueFailedMessage(trx: CrmConn, merchantId: string, messageId: string, now: Date): Promise<"queued" | "blocked"> {
  const row = await trx
    .selectFrom("crm_messages as m")
    .innerJoin("crm_customers as c", (join) => join.onRef("c.merchant_id", "=", "m.merchant_id").onRef("c.id", "=", "m.customer_id"))
    .innerJoin("crm_message_templates as t", "t.id", "m.template_id")
    .select(["m.id", "m.status", "m.purpose", "m.channel", "m.to_address", "m.body", "c.status as customer_status", "t.approval_status"])
    .where("m.merchant_id", "=", merchantId)
    .where("m.id", "=", messageId)
    .forUpdate("m")
    .executeTakeFirst();
  if (!row || row.status !== "failed" || row.purpose !== "transactional") return "blocked";
  if (!row.to_address || !row.body || row.customer_status !== "active" || row.approval_status !== "approved") return "blocked";
  if (row.channel === "email" && (await emailBlockedReason(trx, merchantId, row.to_address, "transactional"))) return "blocked";
  const done = await trx
    .updateTable("crm_messages")
    .set({ status: "queued", attempts: 0, error: null, send_after: now, sent_at: null, provider_message_id: null })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", row.id)
    .where("status", "=", "failed")
    .returning("id")
    .executeTakeFirst();
  return done ? "queued" : "blocked";
}

/** The guest's live voucher another message of the same promo carries; a dead one suppresses this message like an ended programme. */
async function sharedVoucher(trx: CrmTx, merchantId: string, customerId: string, voucherId: string) {
  const row = await trx
    .selectFrom("crm_vouchers")
    .select(["id", "code", "expires_at"])
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("id", "=", voucherId)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (!row) throw new CrmError("Voucher tidak ditemukan.", "not_found");
  return { id: row.id, code: row.code, expiresAt: row.expires_at };
}

/**
 * Withdraws vouchers of messages that will never go out, except one a sibling message of the same
 * "WhatsApp dan email" promo still carries: that guest's other channel needs the code (#540, ADR-088).
 */
export async function voidUnusedVouchers(db: CrmConn, merchantId: string, voucherIds: readonly string[]): Promise<void> {
  if (!voucherIds.length) return;
  await db
    .updateTable("crm_vouchers")
    .set({ status: "void" })
    .where("merchant_id", "=", merchantId)
    .where("id", "in", voucherIds)
    .where("status", "=", "active")
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("crm_messages as m")
            .select(sql`1`.as("one"))
            .where("m.merchant_id", "=", merchantId)
            .whereRef("m.voucher_id", "=", "crm_vouchers.id")
            .where("m.status", "in", ["queued", "sent", "delivered", "read"]),
        ),
      ),
    )
    .execute();
}

/**
 * Decides one message: skipped when it was already decided (dedupe key), suppressed when there is no
 * address, no marketing consent, or (for a promo) another promo reached the customer within the
 * merchant's cap; held back for the control group; otherwise rendered and queued. The cap comes before
 * the control group, so both groups are drawn from the same customers. A voucher is issued only for a
 * message that will actually go out. Account messages (points, level) are never capped.
 */
/** The two lines a struk may carry under its text, as the design writes them (teks-balasan-wa-crm, "YA"). */
export const RECEIPT_POINTS_LINE = "Balas POIN untuk cek poin.";
/** Stamp mode says STEMPEL instead of POIN, never both (PM CRM and the board f2-wa-2-tukar, 4 Nov). */
export const RECEIPT_STAMPS_LINE = "Balas STEMPEL untuk cek stempel.";
export const receiptConsentLine = (branch: string) => `Mau terima kabar dari ${branch}? Balas YA.`;
function withReceiptLines(body: string, lines: { check?: "points" | "stamps"; consentAsk?: boolean }, branch: string): string {
  const added = [...(lines.check ? [lines.check === "stamps" ? RECEIPT_STAMPS_LINE : RECEIPT_POINTS_LINE] : []), ...(lines.consentAsk ? [receiptConsentLine(branch)] : [])];
  return added.length ? `${body}\n${added.join("\n")}` : body;
}

export async function enqueueMessage(trx: CrmTx, input: EnqueueInput): Promise<EnqueueOutcome> {
  const { template } = input;
  const existing = await trx
    .selectFrom("crm_messages")
    .select("id")
    .where("merchant_id", "=", input.merchantId)
    .where("dedupe_key", "=", input.dedupeKey)
    .executeTakeFirst();
  if (existing) return "duplicate";

  const base = {
    merchant_id: input.merchantId,
    customer_id: input.customerId,
    campaign_id: input.campaignId ?? null,
    automation_id: input.automationId ?? null,
    template_id: template.id,
    channel: template.channel,
    purpose: template.purpose,
    dedupe_key: input.dedupeKey,
    created_at: input.now,
    send_after: input.sendAfter ?? input.now,
  };
  const insert = async (values: Record<string, unknown>): Promise<boolean> => {
    const row = await trx
      .insertInto("crm_messages")
      .values({ ...base, ...values })
      .onConflict((oc) => oc.columns(["merchant_id", "dedupe_key"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    return Boolean(row);
  };
  const suppress = async (reason: SuppressedReason): Promise<EnqueueOutcome> =>
    (await insert({ status: "suppressed", suppressed_reason: reason })) ? "suppressed" : "duplicate";

  const customer = await trx
    .selectFrom("crm_customers as c")
    .leftJoin("crm_tiers as t", "t.id", "c.tier_id")
    .select(["c.full_name", "c.status", "c.points_balance", "c.is_test", "t.name as tier_name"])
    .where("c.merchant_id", "=", input.merchantId)
    .where("c.id", "=", input.customerId)
    .executeTakeFirst();
  if (!customer || customer.status !== "active") return suppress("customer_inactive");

  if (template.approvalStatus !== "approved") return suppress("template_not_approved");

  const address = input.toAddress
    ? { value: input.toAddress, verified_at: null }
    : await trx
        .selectFrom("crm_identities")
        .select(["value", "verified_at"])
        .where("customer_id", "=", input.customerId)
        .where("kind", "=", template.channel === "whatsapp" ? "phone" : "email")
        .orderBy(sql`verified_at IS NULL`)
        // Email goes to the newest confirmed address (ADR-080), even one first stored long before it was confirmed.
        .$if(template.channel === "email", (q) => q.orderBy("verified_at", "desc"))
        .orderBy("created_at", "desc")
        .executeTakeFirst();
  if (!address) return suppress("no_address");
  // An automatic email, whatever its purpose, is held to the email promo rules (#540, ADR-084).
  const optIn = needsPromoConsent({ channel: template.channel, purpose: template.purpose, automation_id: input.automationId });
  // An email promo goes only to an address the guest confirmed (ADR-082); a test customer's address is
  // the owner's own, held at delivery unless it is on the owner's test list (ADR-079).
  if (template.channel === "email" && optIn && !input.toAddress && !address.verified_at && !customer.is_test) {
    return suppress("email_unconfirmed");
  }
  // An address that hard-bounced (any email) or complained (promos) at this merchant is not written to (#535).
  if (template.channel === "email") {
    const blocked = await emailBlockedReason(trx, input.merchantId, address.value, optIn ? "marketing" : template.purpose);
    if (blocked) return suppress(blocked);
  }

  if (await accountMessagesStopped(trx, input.merchantId, input.customerId, template.channel, template.purpose)) return suppress("account_stopped");
  if (optIn) {
    const consent = await trx
      .selectFrom("crm_current_consents")
      .select("granted")
      .where("customer_id", "=", input.customerId)
      .where("channel", "=", template.channel)
      .where("purpose", "=", "marketing")
      .executeTakeFirst();
    if (!consent?.granted) return suppress("no_consent");
  }
  // Only a promo counts toward the cap and is held by it; an account message by email is not one.
  if (template.purpose === "marketing") {
    if (!input.skipPromoCap) {
      const capDays = input.promoCapDays ?? (await promoCapDays(trx, input.merchantId));
      if (await hadRecentPromo(trx, input.merchantId, input.customerId, capDays, input.now, input.campaignId)) return suppress("promo_cap");
    }
  }

  if (input.holdout) return (await insert({ status: "holdout", to_address: address.value })) ? "holdout" : "duplicate";

  const vars: Partial<Record<TemplateVariable, string>> = {
    nama: firstNameOrKak(customer.full_name),
    poin: new Intl.NumberFormat("id-ID").format(toInt(customer.points_balance)),
    tier: customer.tier_name ?? "",
    ...input.extraVars,
  };
  if (input.receiptLines?.consentAsk || templateVariables(`${template.subject ?? ""} ${template.body}`).includes("cabang") || template.providerVariables?.includes("cabang")) {
    vars.cabang = await senderNameForCustomer(trx, input.merchantId, input.customerId, input.sender);
  }
  vars.hadiah = NO_REWARD_SENTENCE;
  let voucherId: string | null = null;
  let reward: EmailReward | null = null;
  if (input.voucherProgramId) {
    const program = await getVoucherProgram(trx, input.merchantId, input.voucherProgramId);
    if (!program?.isActive) return suppress("voucher_unavailable");
    let voucher: Awaited<ReturnType<typeof issueVoucher>>;
    try {
      voucher = input.reuseVoucherId
        ? await sharedVoucher(trx, input.merchantId, input.customerId, input.reuseVoucherId)
        : await issueVoucher(trx, {
            merchantId: input.merchantId,
            programId: input.voucherProgramId,
            customerId: input.customerId,
            reason: input.voucherReason ?? "campaign",
            now: input.now,
          });
    } catch (error) {
      // A program that has ended (or was switched off since) suppresses the message instead of
      // failing the whole batch; issueVoucher checks these before it writes anything.
      if (error instanceof CrmError) return suppress("voucher_unavailable");
      throw error;
    }
    voucherId = voucher.id;
    // WhatsApp shows *…* as bold; email gets the code card from the HTML layout instead (#539).
    Object.assign(vars, voucherVariables(program, voucher, { bold: template.channel === "whatsapp" }));
    const summary = rewardSummary(program, voucher);
    if (template.channel === "email" && summary) reward = { sentence: vars.hadiah!, code: voucher.code, summary };
  }
  let body = renderTemplate(template.body, vars);
  // A text saved before the editor refused it may have no words left without a voucher, and any text
  // may render empty; sending either fails for good at OpenWA, so the style's default goes instead
  // (Hermes on #594). A text the owner wrote without letters on purpose ("🎉🎉🎉") goes as written (#600).
  const fallback = template.styleKey ? findStyle(template.styleKey) : null;
  const lostItsWords = emptyWithoutVoucher(template.body) && !/[\p{L}\p{N}]/u.test(body);
  if (fallback && (!body.trim() || lostItsWords)) body = renderTemplate(fallback.body, vars);
  if (input.receiptLines && template.channel === "whatsapp") body = withReceiptLines(body, input.receiptLines, vars.cabang ?? "");
  // The values of the variables the template uses, for a WhatsApp template's parameters at send time.
  const used: Record<string, string> = {};
  for (const key of [...templateVariables(`${template.subject ?? ""} ${template.body}`), ...(template.providerVariables ?? [])]) {
    used[key] = vars[key as TemplateVariable] ?? "";
  }
  const ok = await insert({
    status: "queued",
    to_address: address.value,
    body,
    // An email keeps the subject and code card it was queued with: a later edit changes new messages only (#539).
    subject: template.channel === "email" ? sentSubject(template.subject, vars as Record<string, string>) : null,
    reward: reward ? JSON.stringify(reward) : null,
    receipt: input.receipt && template.channel === "email" ? JSON.stringify(input.receipt) : null,
    voucher_id: voucherId,
    variables: JSON.stringify(used),
    ...(input.receiptLines?.consentAsk ? { consent_ask: true } : {}),
  });
  if (!ok) throw new Error("Message dedupe key taken inside the same transaction");
  return "queued";
}

// ---------------------------------------------------------------- Campaigns

export type CampaignStatus = "draft" | "scheduled" | "sending" | "sent" | "cancelled";

export interface CampaignInput {
  name: string;
  segmentId: string;
  templateId: string;
  voucherProgramId: string | null;
  holdoutPercent: number;
  attributionDays: number;
  /**
   * The campaign form's "WhatsApp dan email" (#737, ADR-093): `templateId` is then a WhatsApp text and this
   * an email text, both promo texts of the merchant, sent as one promo as ADR-088 describes. Null or absent: one channel.
   */
  emailTemplateId?: string | null;
}

export interface CampaignSummary extends CampaignInput {
  id: string;
  status: CampaignStatus;
  scheduledAt: Date | null;
  startedAt: Date | null;
  createdAt: Date;
  segmentName: string;
  templateName: string;
  channel: MessageChannel;
  /**
   * "WhatsApp dan email": one promo that went by both (#540, ADR-088). `channel` is then the WhatsApp text's;
   * `byChannel` is each channel's own result, so the owner reads "WhatsApp terkirim 180, email terkirim 95".
   * Its `counts` are both channels' messages added; the comparison group is counted once, in `counts.holdout`.
   */
  both: boolean;
  /** "WhatsApp dan email" only: guests reached on either channel, guests with a message sent or waiting, and guests who still have one waiting; not messages. */
  people: { reached: number; total: number; waiting: number } | null;
  byChannel: Record<MessageChannel, { counts: CampaignSummary["counts"]; refusedBy: { reason: string; n: number }[] }>;
  /** The campaign this one sends again ("Kirim lagi"), or null. */
  sourceCampaignId: string | null;
  /**
   * Messages by status. `suppressed` is no consent, no contact or cancelled; `capped` is suppressed by
   * the promo cap (they had a promo within the cap), shown apart because it is a promise kept, not a
   * refusal. `unconfirmed` is suppressed for an email address the guest never confirmed (ADR-082), apart
   * so the result says it in the promo screen's words (PM CRM on #673). `unclaimed` is queued and not yet
   * taken by the sender, so the promo can still be cancelled.
   */
  counts: Record<"queued" | "sent" | "delivered" | "read" | "failed" | "suppressed" | "capped" | "unconfirmed" | "holdout" | "unclaimed" | "expired", number>;
  /** Test addresses a test copy went to (ADR-079); never in `counts`, which are the real guests. */
  testAddressesSent: number;
  /**
   * "Tidak dikirim" by its reason (QA N3 on #673), so the result names why as the promo screen does:
   * the reasons without a row of their own (not the cap, expiry or an unconfirmed email), most first.
   */
  refusedBy: { reason: string; n: number }[];
  /**
   * The subjects an email promo went out with instead of its own (#676): each one with the word that
   * caused it, so the result can say "Subjek diganti jadi 'Kabar dari X' karena menyebut 'gratis'."
   * Read from `subject_replaced_from`, which holds the queued subject, or "pengirim: <nama>" when the
   * sender's name carried the word and forced the neutral subject (`bySender`; the 0104 comment says
   * only the first). Empty when every subject went out as written.
   */
  subjectReplaced: { subject: string; word: string; words: string[]; bySender: boolean }[];
}

export function validateCampaign(input: CampaignInput): void {
  if (!input.name.trim() || input.name.trim().length > 80) throw new CrmError("Nama promo wajib diisi, maksimal 80 karakter.");
  if (!input.segmentId) throw new CrmError("Pilih kelompok pelanggan penerima.");
  if (!input.templateId) throw new CrmError("Pilih isi pesan.");
  if (!Number.isInteger(input.holdoutPercent) || input.holdoutPercent < 0 || input.holdoutPercent > 50) {
    throw new CrmError("Kelompok pembanding 0 sampai 50%.");
  }
  if (!Number.isInteger(input.attributionDays) || input.attributionDays < 1 || input.attributionDays > 60) {
    throw new CrmError("Jendela atribusi 1 sampai 60 hari.");
  }
}

/** Stable per customer and campaign, so re-running a campaign never moves someone between groups. */
export function inHoldout(campaignId: string, customerId: string, percent: number): boolean {
  if (percent <= 0) return false;
  const bucket = createHash("sha256").update(`${campaignId}:${customerId}`).digest().readUInt32BE(0) % 100;
  return bucket < percent;
}

const EMPTY_COUNTS = { queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, suppressed: 0, capped: 0, unconfirmed: 0, holdout: 0, unclaimed: 0, expired: 0 };

export async function listCampaigns(db: CrmConn, merchantId: string, campaignId?: string): Promise<CampaignSummary[]> {
  const rows = await db
    .selectFrom("crm_campaigns as c")
    .innerJoin("crm_segments as s", "s.id", "c.segment_id")
    .innerJoin("crm_message_templates as t", "t.id", "c.template_id")
    .select([
      "c.id",
      "c.name",
      "c.segment_id",
      "c.template_id",
      "c.voucher_program_id",
      "c.holdout_percent",
      "c.attribution_days",
      "c.status",
      "c.scheduled_at",
      "c.started_at",
      "c.created_at",
      "c.source_campaign_id",
      "c.email_template_id",
      "s.name as segment_name",
      "t.name as template_name",
      "t.channel",
    ])
    .where("c.merchant_id", "=", merchantId)
    .$if(Boolean(campaignId), (q) => q.where("c.id", "=", campaignId!))
    .orderBy("c.created_at", "desc")
    .execute();
  const counts = rows.length
    ? await db
        .selectFrom("crm_messages")
        .select([
          "campaign_id",
          "channel",
          "status",
          (eb) => eb.fn.countAll<string>().as("n"),
          sql<string>`count(*) filter (where suppressed_reason = 'promo_cap')`.as("capped"),
          sql<string>`count(*) filter (where suppressed_reason = 'email_unconfirmed')`.as("unconfirmed"),
          sql<string>`count(*) filter (where claimed_at is null)`.as("unclaimed"),
          sql<string>`count(*) filter (where suppressed_reason = 'promo_expired')`.as("expired"),
        ])
        .where("merchant_id", "=", merchantId)
        .where(
          "campaign_id",
          "in",
          rows.map((r) => r.id),
        )
        .where(notTestCustomer(merchantId, "crm_messages.customer_id"))
        .groupBy(["campaign_id", "channel", "status"])
        .execute()
    : [];
  const bothIds = rows.filter((r) => r.email_template_id !== null).map((r) => r.id);
  const people = bothIds.length
    ? await db
        .selectFrom("crm_messages")
        .select([
          "campaign_id",
          sql<string>`count(distinct customer_id) filter (where status in ('sent','delivered','read'))`.as("reached"),
          sql<string>`count(distinct customer_id) filter (where status in ('queued','sent','delivered','read'))`.as("total"),
          sql<string>`count(distinct customer_id) filter (where status = 'queued')`.as("waiting"),
        ])
        .where("merchant_id", "=", merchantId)
        .where("campaign_id", "in", bothIds)
        .where(notTestCustomer(merchantId, "crm_messages.customer_id"))
        .groupBy("campaign_id")
        .execute()
    : [];
  const testCopies = rows.length
    ? await db
        .selectFrom("crm_messages as m")
        .innerJoin("crm_customers as c", (join) => join.onRef("c.merchant_id", "=", "m.merchant_id").onRef("c.id", "=", "m.customer_id"))
        .select(["m.campaign_id", sql<string>`count(DISTINCT m.to_address)`.as("n")])
        .where("m.merchant_id", "=", merchantId)
        .where(
          "m.campaign_id",
          "in",
          rows.map((r) => r.id),
        )
        .where("c.is_test", "=", true)
        .where("m.status", "in", ["sent", "delivered", "read"])
        .groupBy("m.campaign_id")
        .execute()
    : [];
  const refused = rows.length
    ? await db
        .selectFrom("crm_messages")
        .select(["campaign_id", "channel", "suppressed_reason", (eb) => eb.fn.countAll<string>().as("n")])
        .where("merchant_id", "=", merchantId)
        .where(
          "campaign_id",
          "in",
          rows.map((r) => r.id),
        )
        .where("status", "=", "suppressed")
        .where("suppressed_reason", "not in", ["promo_cap", "promo_expired", "email_unconfirmed"])
        .where(notTestCustomer(merchantId, "crm_messages.customer_id"))
        .groupBy(["campaign_id", "channel", "suppressed_reason"])
        .execute()
    : [];
  const replaced = rows.length
    ? await db
        .selectFrom("crm_messages")
        // One row per subject: the sender's name is one value per subject (it differs only when the subject itself carries it), so min() keeps a branch's variants from using up the notes.
        .select(["campaign_id", "subject", "subject_replaced_from", sql<string | null>`min(variables->>'cabang')`.as("cabang")])
        .where("merchant_id", "=", merchantId)
        .where(
          "campaign_id",
          "in",
          rows.map((r) => r.id),
        )
        .where("subject_replaced_from", "is not", null)
        .where(notTestCustomer(merchantId, "crm_messages.customer_id"))
        .groupBy(["campaign_id", "subject", "subject_replaced_from"])
        .orderBy("subject")
        .execute()
    : [];
  return rows.map((row) => {
    /** The campaign's messages added up; `channel` narrows it to one channel's. */
    const fold = (channel?: MessageChannel) => {
      const own = { ...EMPTY_COUNTS };
      for (const c of counts) {
        if (c.campaign_id !== row.id || (channel && c.channel !== channel)) continue;
        const capped = c.status === "suppressed" ? toInt(c.capped) : 0;
        const unconfirmed = c.status === "suppressed" ? toInt(c.unconfirmed) : 0;
        own[c.status as keyof typeof EMPTY_COUNTS] += toInt(c.n) - capped - unconfirmed;
        own.capped += capped;
        own.unconfirmed += unconfirmed;
        if (c.status === "queued") own.unclaimed += toInt(c.unclaimed);
        // Still among "Tidak dikirim" (suppressed); counted apart so the status can say why (#587 item 6).
        if (c.status === "suppressed") own.expired += toInt(c.expired);
      }
      return own;
    };
    const refusedOf = (channel?: MessageChannel) => {
      const byReason = new Map<string, number>();
      for (const r of refused) if (r.campaign_id === row.id && (!channel || r.channel === channel)) byReason.set(r.suppressed_reason ?? "", (byReason.get(r.suppressed_reason ?? "") ?? 0) + toInt(r.n));
      return [...byReason].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason));
    };
    const own = fold();
    return {
      id: row.id,
      name: row.name,
      segmentId: row.segment_id,
      templateId: row.template_id,
      voucherProgramId: row.voucher_program_id,
      holdoutPercent: row.holdout_percent,
      attributionDays: row.attribution_days,
      status: row.status as CampaignStatus,
      scheduledAt: row.scheduled_at,
      startedAt: row.started_at,
      createdAt: row.created_at,
      segmentName: row.segment_name,
      templateName: row.template_name,
      channel: row.channel as MessageChannel,
      both: row.email_template_id !== null,
      people: row.email_template_id === null ? null : { reached: toInt(people.find((p) => p.campaign_id === row.id)?.reached ?? 0), total: toInt(people.find((p) => p.campaign_id === row.id)?.total ?? 0), waiting: toInt(people.find((p) => p.campaign_id === row.id)?.waiting ?? 0) },
      byChannel: { whatsapp: { counts: fold("whatsapp"), refusedBy: refusedOf("whatsapp") }, email: { counts: fold("email"), refusedBy: refusedOf("email") } },
      sourceCampaignId: row.source_campaign_id,
      counts: own,
      testAddressesSent: toInt(testCopies.find((t) => t.campaign_id === row.id)?.n ?? 0),
      refusedBy: refusedOf(),
      subjectReplaced: replaced
        .filter((r) => r.campaign_id === row.id)
        .flatMap((r) => {
          const why = replacedSubjectReason(r.subject_replaced_from ?? "", r.cabang ?? "");
          return r.subject && why ? [{ subject: r.subject, ...why }] : [];
        })
        .filter((r, at, all) => all.findIndex((o) => o.subject === r.subject && o.words.join() === r.words.join() && o.bySender === r.bySender) === at),
    };
  });
}

export async function getCampaign(db: CrmConn, merchantId: string, campaignId: string): Promise<CampaignSummary | null> {
  return (await listCampaigns(db, merchantId, campaignId))[0] ?? null;
}

async function assertOwned(db: CrmConn, merchantId: string, input: CampaignInput) {
  const [segment, template] = await Promise.all([
    db.selectFrom("crm_segments").select("id").where("merchant_id", "=", merchantId).where("id", "=", input.segmentId).executeTakeFirst(),
    getTemplate(db, merchantId, input.templateId),
  ]);
  if (!segment) throw new CrmError("Kelompok pelanggan tidak ditemukan.", "not_found");
  if (!template) throw new CrmError("Isi pesan tidak ditemukan.", "not_found");
  if (template.purpose !== "marketing") throw new CrmError("Kirim promo memakai isi pesan promo.");
  if (input.emailTemplateId) {
    const email = await getTemplate(db, merchantId, input.emailTemplateId);
    if (!email) throw new CrmError("Isi pesan email tidak ditemukan.", "not_found");
    // The pair is one promo on its two channels: a WhatsApp text and an email text, both promo texts (ADR-088, ADR-093).
    if (template.channel !== "whatsapp" || email.channel !== "email" || email.purpose !== "marketing") {
      throw new CrmError("Pilih satu isi pesan WhatsApp dan satu isi pesan email promo.");
    }
  }
  if (input.voucherProgramId) {
    const program = await getVoucherProgram(db, merchantId, input.voucherProgramId);
    if (!program) throw new CrmError("Voucher tidak ditemukan.", "not_found");
    if (program.sharedCode) throw new CrmError("Kirim promo membagikan voucher pribadi, bukan kode bersama.");
  }
  return template;
}

export async function saveCampaign(
  db: CrmConn,
  merchantId: string,
  id: string | null,
  input: CampaignInput,
  createdBy: string | null = null,
): Promise<string> {
  validateCampaign(input);
  await assertOwned(db, merchantId, input);
  const values = {
    name: input.name.trim(),
    segment_id: input.segmentId,
    template_id: input.templateId,
    email_template_id: input.emailTemplateId ?? null,
    voucher_program_id: input.voucherProgramId,
    holdout_percent: input.holdoutPercent,
    attribution_days: input.attributionDays,
  };
  if (id) {
    const row = await db
      .updateTable("crm_campaigns")
      .set(values)
      .where("merchant_id", "=", merchantId)
      .where("id", "=", id)
      .where("status", "=", "draft")
      .returning("id")
      .executeTakeFirst();
    if (!row) throw new CrmError("Hanya promo draf yang bisa diubah.");
    return row.id;
  }
  const row = await db
    .insertInto("crm_campaigns")
    .values({ merchant_id: merchantId, ...values, created_by: createdBy })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Marks a draft scheduled, with no reach check. Staff go through `scheduleCampaign` in ./send-reach,
 * which refuses a send that reaches nobody first (#601); this is its last step.
 */
export async function markCampaignScheduled(db: CrmConn, merchantId: string, campaignId: string, at: Date, now = new Date()) {
  const when = at < now ? now : at;
  const row = await db
    .updateTable("crm_campaigns")
    .set({ status: "scheduled", scheduled_at: when })
    .where("merchant_id", "=", merchantId)
    .where("id", "=", campaignId)
    .where("status", "=", "draft")
    .returning("id")
    .executeTakeFirst();
  if (!row) throw new CrmError("Hanya promo draf yang bisa dijadwalkan.");
}

/**
 * Stops a campaign and withdraws what it queued and the dispatcher has not yet claimed, with their
 * vouchers. A claimed message is being sent or was sent: it stays, and so does its voucher (ADR-069).
 * A campaign that already finished queueing can still be cancelled while some messages are unclaimed.
 */
export async function cancelCampaign(db: CrmConn, merchantId: string, campaignId: string) {
  await inTransaction(db, async (trx) => {
    const row = await trx
      .updateTable("crm_campaigns")
      .set({ status: "cancelled" })
      .where("merchant_id", "=", merchantId)
      .where("id", "=", campaignId)
      .where((eb) =>
        eb.or([
          eb("status", "in", ["draft", "scheduled", "sending"]),
          eb.and([
            eb("status", "=", "sent"),
            eb.exists(
              eb
                .selectFrom("crm_messages as m")
                .select(sql`1`.as("one"))
                .where("m.merchant_id", "=", merchantId)
                .whereRef("m.campaign_id", "=", "crm_campaigns.id")
                .where("m.status", "=", "queued")
                .where("m.claimed_at", "is", null),
            ),
          ]),
        ]),
      )
      .returning("id")
      .executeTakeFirst();
    if (!row) throw new CrmError("Promo ini sudah terkirim atau dibatalkan.");
    const withdrawn = await trx
      .updateTable("crm_messages")
      .set({ status: "suppressed", suppressed_reason: "campaign_cancelled" satisfies SuppressedReason })
      .where("merchant_id", "=", merchantId)
      .where("campaign_id", "=", campaignId)
      .where("status", "=", "queued")
      .where("claimed_at", "is", null)
      .returning("voucher_id")
      .execute();
    // Vouchers made for messages that will never go out are withdrawn with them.
    const voucherIds = withdrawn.map((m) => m.voucher_id).filter((v): v is string => Boolean(v));
    await voidUnusedVouchers(trx, merchantId, voucherIds);
  });
}

/**
 * Scheduled queueing (campaigns, time-based automations) for one merchant runs in one tick at a
 * time. Two overlapping ticks would otherwise race on the same dedupe keys. Held until the batch
 * transaction ends; false means another tick holds it.
 */
async function claimMerchantMessaging(trx: CrmTx, merchantId: string): Promise<boolean> {
  const { rows } = await sql<{ ok: boolean }>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`crm:messaging:${merchantId}`}, 0)) AS ok`.execute(trx);
  return rows[0]?.ok === true;
}

/**
 * Turns due campaigns into messages. The segment is re-snapshotted at send time; each member's
 * message has a dedupe key, so a crash half way and a re-run never double-sends.
 */
export async function runDueCampaigns(db: CrmConn, now: Date, senderNames?: SenderNamesLookup): Promise<{ campaigns: number; queued: number }> {
  const due = await db
    .selectFrom("crm_campaigns")
    .select(["id", "merchant_id"])
    .where((eb) => eb.or([eb("status", "=", "sending"), eb.and([eb("status", "=", "scheduled"), eb("scheduled_at", "<=", now)])]))
    .orderBy("scheduled_at")
    .limit(20)
    .execute();
  let queued = 0;
  let campaigns = 0;
  for (const { id, merchant_id: merchantId } of due) {
    const campaign = await db
      .updateTable("crm_campaigns")
      .set({ status: "sending", started_at: sql`coalesce(started_at, ${now})` })
      .where("id", "=", id)
      .where("status", "in", ["scheduled", "sending"])
      .returning(["segment_id", "template_id", "email_template_id", "voucher_program_id", "holdout_percent", "holdout_seed", "source_campaign_id", "started_at"])
      .executeTakeFirst();
    if (!campaign) continue;
    const template = await getTemplate(db, merchantId, campaign.template_id);
    if (!template) continue;
    // "WhatsApp dan email" (#540, ADR-088): the same promo's email text. Its messages sit beside the WhatsApp ones.
    const emailTemplate = campaign.email_template_id ? await getTemplate(db, merchantId, campaign.email_template_id) : null;
    if (campaign.email_template_id && !emailTemplate) continue;
    const sender = senderNames ? await senderNames(merchantId) : undefined;
    await refreshSegment(db, merchantId, campaign.segment_id, now);
    const capDays = await promoCapDays(db, merchantId);
    // "Kirim lagi" leaves out whoever the first send already brought back or still holds its voucher.
    const skip = campaign.source_campaign_id ? await sendAgainSkips(db, merchantId, campaign.source_campaign_id, now) : new Set<string>();
    const seed = campaign.holdout_seed ?? id;
    // The comparison group is drawn once, before the first batch (#587 item 5). A campaign that started
    // queueing before the draw existed keeps the per-customer hash it started with.
    const draw = await drawCampaignHoldout(db, merchantId, id, { seed, percent: campaign.holdout_percent, sourceCampaignId: campaign.source_campaign_id, segmentId: campaign.segment_id, template, emailTemplate, capDays, skip, sender }, now);
    if (draw === "busy") continue;
    // The owner's test customers who match the group (ADR-079): never in the group's snapshot, its
    // comparison group, its counts or the promo cap, but they get the same promo, queued with the first
    // batch and due just ahead of it, so QA sees it early even when the guests' queue spans days.
    // Delivery writes only to an address on the test list, under the number's daily limit and hours.
    const segment = await getSegment(db, merchantId, campaign.segment_id);
    const purpose = template.purpose === "marketing" ? "marketing" : "transactional";
    // Each channel's own test copies; with one template that is its channel alone.
    const testsBy = async (tpl: Template) =>
      segment ? await eligibleCustomerIds(db, merchantId, segment.rules, now, { purpose, channel: tpl.channel, capDays: 0, exclude: skip, tests: true }) : [];
    const tests = await testsBy(template);
    const emailTests = emailTemplate ? await testsBy(emailTemplate) : [];
    // Held back once for both channels: a guest in the comparison group gets neither message.
    const held = emailTemplate ? await heldOutIds(db, merchantId, id) : new Set<string>();
    const keyOf = (tpl: Template, customerId: string) => `campaign:${id}:${customerId}${tpl === emailTemplate ? ":email" : ""}`;
    /** The voucher already made for this guest's WhatsApp message: the email shows the same code. */
    const carried = async (trx: CrmTx, customerId: string) =>
      emailTemplate ? ((await trx.selectFrom("crm_messages").select("voucher_id").where("merchant_id", "=", merchantId).where("dedupe_key", "=", keyOf(template, customerId)).executeTakeFirst())?.voucher_id ?? null) : null;
    let after = "00000000-0000-0000-0000-000000000000";
    let complete = true;
    for (let first = true; ; first = false) {
      const members = await db
        .selectFrom("crm_segment_members")
        .select("customer_id")
        .where("merchant_id", "=", merchantId)
        .where("segment_id", "=", campaign.segment_id)
        .where("customer_id", ">", after)
        .orderBy("customer_id")
        .limit(200)
        .execute();
      if (!members.length && !(first && (tests.length || emailTests.length))) break;
      const claimed = await inTransaction(db, async (trx) => {
        if (!(await claimMerchantMessaging(trx, merchantId))) return false;
        // Staff may cancel while a big audience is being queued; stop at the next batch.
        const current = await trx.selectFrom("crm_campaigns").select("status").where("id", "=", id).forUpdate().executeTakeFirst();
        if (current?.status !== "sending") return false;
        const queue = async (tpl: Template, customerId: string, extra: Partial<Parameters<typeof enqueueMessage>[1]>) => {
          const outcome = await enqueueMessage(trx, {
            merchantId,
            customerId,
            template: tpl,
            dedupeKey: keyOf(tpl, customerId),
            now,
            campaignId: id,
            voucherProgramId: campaign.voucher_program_id,
            voucherReason: "campaign",
            reuseVoucherId: tpl === emailTemplate ? await carried(trx, customerId) : null,
            sender,
            ...extra,
          });
          if (outcome === "queued") queued++;
        };
        // Test copies are queued with the first batch, due just ahead of it (ADR-079).
        const copy = { sendAfter: new Date(now.getTime() - 1), skipPromoCap: true };
        if (first) {
          for (const customerId of tests) await queue(template, customerId, copy);
          for (const customerId of emailTests) await queue(emailTemplate!, customerId, copy);
        }
        for (const { customer_id: customerId } of members) {
          if (skip.has(customerId) || held.has(customerId)) continue;
          // Drawn: the held-out rows exist already, so this key finds them (duplicate).
          const holdout = draw === "legacy" ? inHoldout(seed, customerId, campaign.holdout_percent) : false;
          await queue(template, customerId, { holdout, promoCapDays: capDays });
          if (emailTemplate) await queue(emailTemplate, customerId, { promoCapDays: capDays });
        }
        return true;
      });
      // Another tick is queueing for this merchant (it finishes the campaign, or the next tick resumes
      // it), or the campaign was cancelled.
      if (!claimed) {
        complete = false;
        break;
      }
      if (!members.length) break;
      after = members[members.length - 1].customer_id;
    }
    if (!complete) continue;
    const finished = await db.updateTable("crm_campaigns").set({ status: "sent" }).where("id", "=", id).where("status", "=", "sending").returning("id").executeTakeFirst();
    if (finished) campaigns++;
  }
  return { campaigns, queued };
}

/**
 * Draws a campaign's comparison group once (#587 item 5): the eligible customers of its group, and of
 * those exactly `holdoutSize` (none under 20 people), or a "Kirim lagi"'s source group. Their rows are
 * written as `holdout` and `holdout_drawn_at` stamped in one transaction under the merchant's
 * messaging lock, so a send resumed in a later tick never draws again. "legacy": the campaign queued
 * messages before the draw existed; "busy": another tick holds the lock.
 */
async function drawCampaignHoldout(
  db: CrmConn,
  merchantId: string,
  campaignId: string,
  c: { seed: string; percent: number; sourceCampaignId: string | null; segmentId: string; template: Template; emailTemplate?: Template | null; capDays: number; skip: ReadonlySet<string>; sender?: string | SenderNames },
  now: Date,
): Promise<"drawn" | "legacy" | "busy"> {
  return inTransaction(db, async (trx) => {
    if (!(await claimMerchantMessaging(trx, merchantId))) return "busy";
    const row = await trx.selectFrom("crm_campaigns").select("holdout_drawn_at").where("id", "=", campaignId).where("merchant_id", "=", merchantId).forUpdate().executeTakeFirst();
    if (!row) return "busy";
    if (row.holdout_drawn_at) return "drawn";
    const started = await trx.selectFrom("crm_messages").select("id").where("merchant_id", "=", merchantId).where("campaign_id", "=", campaignId).limit(1).executeTakeFirst();
    if (started) return "legacy";
    const segment = await getSegment(trx, merchantId, c.segmentId);
    // Never stamp "drawn" on a draw that could not happen: the screen promised a comparison group (#593 review).
    if (!segment && c.percent > 0) throw new Error(`Campaign ${campaignId}: its group is missing, so its comparison group cannot be drawn`);
    if (segment && c.percent > 0) {
      const purpose = c.template.purpose === "marketing" ? "marketing" : "transactional";
      // Drawn on the send's channel, as `reachRefusal` and the promo screen count it (#609).
      // "WhatsApp dan email": one comparison group of the people either channel reaches, one held row each (#540, ADR-088).
      const options = { purpose, capDays: c.capDays, exclude: c.skip } as const;
      const eligible = await eligibleCustomerIds(trx, merchantId, segment.rules, now, { ...options, channel: c.emailTemplate ? "both" : c.template.channel });
      const onWhatsApp = c.emailTemplate ? new Set(await eligibleCustomerIds(trx, merchantId, segment.rules, now, { ...options, channel: "whatsapp" })) : null;
      const carried = c.sourceCampaignId ? await chainHoldoutIds(trx, merchantId, c.sourceCampaignId) : undefined;
      for (const customerId of drawHoldout(c.seed, eligible, c.percent, carried)) {
        const emailOnly = c.emailTemplate && !onWhatsApp!.has(customerId);
        await enqueueMessage(trx, {
          merchantId,
          customerId,
          template: emailOnly ? c.emailTemplate! : c.template,
          dedupeKey: `campaign:${campaignId}:${customerId}${emailOnly ? ":email" : ""}`,
          now,
          campaignId,
          holdout: true,
          promoCapDays: c.capDays,
          sender: c.sender,
        });
      }
    }
    await trx.updateTable("crm_campaigns").set({ holdout_drawn_at: now }).where("id", "=", campaignId).where("merchant_id", "=", merchantId).execute();
    return "drawn";
  });
}

/** The guests a campaign held back (its comparison group). */
async function heldOutIds(db: CrmConn, merchantId: string, campaignId: string): Promise<Set<string>> {
  const rows = await db.selectFrom("crm_messages").select("customer_id").distinct().where("merchant_id", "=", merchantId).where("campaign_id", "=", campaignId).where("status", "=", "holdout").execute();
  return new Set(rows.map((r) => r.customer_id));
}

async function campaignChain(db: CrmConn, merchantId: string, sourceCampaignId: string): Promise<{ chain: string[]; firstStartedAt: Date | null }> {
  // A send again of a send again walks back to the first send, however long the chain (#593 audit:
  // a cap of ten hops dropped the first sends' comparison group and skips). The depth bound only
  // guards against a loop, which `createQuickPromo` cannot make (a source must be sent already).
  const { rows } = await sql<{ id: string; started_at: Date | null }>`
    WITH RECURSIVE chain (id, source_campaign_id, started_at, depth) AS (
      SELECT id, source_campaign_id, started_at, 0 FROM crm_campaigns WHERE merchant_id = ${merchantId} AND id = ${sourceCampaignId}
      UNION ALL
      SELECT k.id, k.source_campaign_id, k.started_at, chain.depth + 1
      FROM crm_campaigns k JOIN chain ON k.id = chain.source_campaign_id
      WHERE k.merchant_id = ${merchantId} AND chain.depth < 1000
    )
    SELECT id, started_at FROM chain ORDER BY depth`.execute(db);
  const started = rows.filter((r) => r.started_at);
  return { chain: rows.map((r) => r.id), firstStartedAt: started.length ? new Date(started[started.length - 1].started_at!) : null };
}

/** How many guests still wait for a message from this chain (the daily limit): a send again leaves them out. */
export async function chainWaitingCount(db: CrmConn, merchantId: string, sourceCampaignId: string): Promise<number> {
  const { chain } = await campaignChain(db, merchantId, sourceCampaignId);
  if (!chain.length) return 0;
  const row = await db
    .selectFrom("crm_messages")
    .select((eb) => eb.fn.count<string>("customer_id").distinct().as("n"))
    .where("merchant_id", "=", merchantId)
    .where("campaign_id", "in", chain)
    .where("status", "=", "queued")
    .executeTakeFirst();
  return toInt(row?.n ?? 0);
}

/** The comparison group of a "Kirim lagi" chain: whoever any send of it kept back (#587 item 5). */
export async function chainHoldoutIds(db: CrmConn, merchantId: string, sourceCampaignId: string): Promise<Set<string>> {
  const { chain } = await campaignChain(db, merchantId, sourceCampaignId);
  if (!chain.length) return new Set();
  const rows = await db.selectFrom("crm_messages").select("customer_id").distinct().where("merchant_id", "=", merchantId).where("campaign_id", "in", chain).where("status", "=", "holdout").execute();
  return new Set(rows.map((r) => r.customer_id));
}

/**
 * Customers a "Kirim lagi" of `sourceCampaignId` leaves out (ADR-069): those who ordered since the
 * first send of the chain started, those still holding an active voucher from any send of it, and
 * those whose message from it is still waiting to go out.
 */
export async function sendAgainSkips(db: CrmConn, merchantId: string, sourceCampaignId: string, now: Date): Promise<Set<string>> {
  const { chain, firstStartedAt } = await campaignChain(db, merchantId, sourceCampaignId);
  if (!chain.length || !firstStartedAt) return new Set();
  const [returned, holding, waiting] = await Promise.all([
    db
      .selectFrom("crm_orders")
      .select("customer_id")
      .distinct()
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "is not", null)
      .where("counted_spend", ">", "0")
      .where("ordered_at", ">=", firstStartedAt)
      .execute(),
    db
      .selectFrom("crm_messages as m")
      .innerJoin("crm_vouchers as v", "v.id", "m.voucher_id")
      .select("m.customer_id")
      .where("m.merchant_id", "=", merchantId)
      .where("m.campaign_id", "in", chain)
      .where("v.status", "=", "active")
      .where("v.expires_at", ">", now)
      .execute(),
    // A promo is "sent" once everything is queued; the daily limit can hold messages for days. Who is
    // still waiting for this chain's message is not queued a second one, with the cap off and no
    // voucher too (#593 audit).
    db
      .selectFrom("crm_messages")
      .select("customer_id")
      .where("merchant_id", "=", merchantId)
      .where("campaign_id", "in", chain)
      .where("status", "=", "queued")
      .execute(),
  ]);
  return new Set([...returned.map((r) => r.customer_id!), ...holding.map((r) => r.customer_id), ...waiting.map((r) => r.customer_id)]);
}

export interface CampaignGroupResult {
  customers: number;
  converted: number;
  revenue: number;
  conversionRate: number;
}

export interface CampaignReport {
  treated: CampaignGroupResult;
  holdout: CampaignGroupResult;
  /** Extra conversion in percentage points, treated minus holdout. Null until both groups have people. */
  liftPoints: number | null;
  vouchersIssued: number;
  vouchersUsed: number;
  cost: number;
  windowEndsAt: Date | null;
}

/**
 * Compares customers who got the message with the held-back group over the attribution window:
 * how many ordered and what they spent. The difference is what the campaign added.
 */
export async function campaignReport(db: CrmConn, merchantId: string, campaignId: string): Promise<CampaignReport | null> {
  const campaign = await db
    .selectFrom("crm_campaigns")
    .select(["started_at", "attribution_days"])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", campaignId)
    .executeTakeFirst();
  if (!campaign) return null;
  const empty: CampaignGroupResult = { customers: 0, converted: 0, revenue: 0, conversionRate: 0 };
  if (!campaign.started_at) {
    return { treated: empty, holdout: empty, liftPoints: null, vouchersIssued: 0, vouchersUsed: 0, cost: 0, windowEndsAt: null };
  }
  const start = campaign.started_at;
  const end = new Date(start.getTime() + campaign.attribution_days * 86_400_000);
  // One row per guest, whatever number of messages they got ("WhatsApp dan email" is two), so a guest and
  // their order are counted once (#540, ADR-088).
  const rows = await db
    .selectFrom((eb) =>
      eb
        .selectFrom("crm_messages as m")
        .select([
          "m.customer_id",
          sql<string>`case when bool_or(m.status = 'holdout') then 'holdout' else 'treated' end`.as("grp"),
          sql<string>`sum(m.cost)`.as("cost"),
        ])
        .where("m.merchant_id", "=", merchantId)
        .where("m.campaign_id", "=", campaignId)
        .where("m.status", "not in", ["suppressed"])
        // The result measures guests: a test customer's copy is left out (ADR-079).
        .where(notTestCustomer(merchantId, "m.customer_id"))
        .groupBy("m.customer_id")
        .as("p"),
    )
    .leftJoin(
      (eb) =>
        eb
          .selectFrom("crm_orders")
          .select(["customer_id", (e) => e.fn.sum<string>("counted_spend").as("spend")])
          .where("merchant_id", "=", merchantId)
          .where("counted_spend", ">", "0")
          .where("ordered_at", ">=", start)
          .where("ordered_at", "<", end)
          .groupBy("customer_id")
          .as("o"),
      (join) => join.onRef("o.customer_id", "=", "p.customer_id"),
    )
    .select([
      "p.grp",
      (eb) => eb.fn.countAll<string>().as("customers"),
      sql<string>`count(o.customer_id)`.as("converted"),
      sql<string>`coalesce(sum(o.spend), 0)`.as("revenue"),
      sql<string>`coalesce(sum(p.cost), 0)`.as("cost"),
    ])
    .groupBy("p.grp")
    .execute();
  const group = (name: string): CampaignGroupResult => {
    const row = rows.find((r) => r.grp === name);
    if (!row) return empty;
    const customers = toInt(row.customers);
    const converted = toInt(row.converted);
    return { customers, converted, revenue: toInt(row.revenue), conversionRate: customers ? converted / customers : 0 };
  };
  const treated = group("treated");
  const holdout = group("holdout");
  const vouchers = await db
    .selectFrom("crm_messages as m")
    .innerJoin("crm_vouchers as v", "v.id", "m.voucher_id")
    // A voucher shared by a guest's two messages counts once (#540, ADR-088).
    .select([sql<string>`count(distinct v.id)`.as("issued"), sql<string>`count(distinct v.id) filter (where v.status = 'used')`.as("used")])
    .where("m.merchant_id", "=", merchantId)
    .where("m.campaign_id", "=", campaignId)
    .where(notTestCustomer(merchantId, "m.customer_id"))
    .executeTakeFirstOrThrow();
  return {
    treated,
    holdout,
    liftPoints: treated.customers && holdout.customers ? (treated.conversionRate - holdout.conversionRate) * 100 : null,
    vouchersIssued: toInt(vouchers.issued),
    vouchersUsed: toInt(vouchers.used),
    cost: rows.reduce((sum, r) => sum + toInt(r.cost), 0),
    windowEndsAt: end,
  };
}

// ---------------------------------------------------------------- Automations

export const AUTOMATION_TRIGGERS: readonly { key: AutomationTrigger; name: string; daysLabel: string | null; description: string }[] = [
  { key: "first_order", name: "Pesanan pertama", daysLabel: null, description: "Terima kasih setelah pesanan pertama selesai." },
  { key: "birthday", name: "Ulang tahun", daysLabel: null, description: "Dikirim pagi hari di tanggal ulang tahun." },
  { key: "inactive", name: "Lama tidak datang", daysLabel: "Tidak datang selama (hari)", description: "Mengajak kembali pelanggan yang lama tidak datang." },
  { key: "points_expiring", name: "Poin akan hangus", daysLabel: "Ingatkan sebelum (hari)", description: "Mengingatkan poin yang akan hangus." },
  { key: "tier_upgraded", name: "Naik level", daysLabel: null, description: "Ucapan selamat saat pelanggan naik level." },
];

export { AUTOMATION_SEND_BY, type AutomationSendBy } from "@/lib/crm/send-by";

/** The channel a merchant's new automations start with: WhatsApp for merchants from before #540, else WhatsApp then email. */
export async function defaultSendBy(db: CrmConn, merchantId: string): Promise<AutomationSendBy> {
  const row = await db.selectFrom("crm_automation_defaults").select("send_by").where("merchant_id", "=", merchantId).executeTakeFirst();
  return (row?.send_by as AutomationSendBy | undefined) ?? "whatsapp_then_email";
}

export interface Automation {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  days: number;
  templateId: string;
  voucherProgramId: string | null;
  cooldownDays: number;
  isActive: boolean;
  sendBy: AutomationSendBy;
}

/** Without `sendBy`, a new automation takes the merchant's default and a saved one keeps its own. */
export type AutomationInput = Omit<Automation, "id" | "sendBy"> & { sendBy?: AutomationSendBy };

export async function listAutomations(db: CrmConn, merchantId: string, onlyActive = false) {
  const rows = await db
    .selectFrom("crm_automations as a")
    .innerJoin("crm_message_templates as t", "t.id", "a.template_id")
    .select([
      "a.id",
      "a.name",
      "a.trigger",
      "a.days",
      "a.template_id",
      "a.voucher_program_id",
      "a.cooldown_days",
      "a.is_active",
      "a.send_by",
      "t.name as template_name",
      "t.channel",
      (eb) =>
        eb
          .selectFrom("crm_messages as m")
          .select(sql<string>`count(*) filter (where m.status in ('sent','delivered','read'))`.as("n"))
          .whereRef("m.automation_id", "=", "a.id")
          // Real guests only: a test customer's copy is not a guest reached (ADR-079).
          .where(notTestCustomer(merchantId, "m.customer_id"))
          .as("sent_count"),
    ])
    .where("a.merchant_id", "=", merchantId)
    .$if(onlyActive, (q) => q.where("a.is_active", "=", true))
    .orderBy("a.created_at")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    trigger: row.trigger as AutomationTrigger,
    days: row.days,
    templateId: row.template_id,
    voucherProgramId: row.voucher_program_id,
    cooldownDays: row.cooldown_days,
    isActive: row.is_active,
    sendBy: row.send_by as AutomationSendBy,
    templateName: row.template_name,
    channel: row.channel as MessageChannel,
    sentCount: toInt(row.sent_count),
  }));
}

export async function saveAutomation(db: CrmConn, merchantId: string, id: string | null, input: AutomationInput): Promise<string> {
  if (!input.name.trim() || input.name.trim().length > 80) throw new CrmError("Nama pesan otomatis wajib diisi, maksimal 80 karakter.");
  if (!AUTOMATION_TRIGGERS.some((t) => t.key === input.trigger)) throw new CrmError("Pilihan “dikirim saat” tidak dikenal.");
  if (!Number.isInteger(input.days) || input.days < 0 || input.days > 365) throw new CrmError("Jumlah hari 0 sampai 365.");
  if ((input.trigger === "inactive" || input.trigger === "points_expiring") && input.days < 1) {
    throw new CrmError("Untuk pesan otomatis ini, isi 1 sampai 365 hari.");
  }
  if (!Number.isInteger(input.cooldownDays) || input.cooldownDays < 0 || input.cooldownDays > 365) {
    throw new CrmError("Jeda antar pesan 0 sampai 365 hari.");
  }
  const template = await getTemplate(db, merchantId, input.templateId);
  if (!template) throw new CrmError("Isi pesan tidak ditemukan.", "not_found");
  if (input.sendBy && !AUTOMATION_SEND_BY.includes(input.sendBy)) throw new CrmError("Pilihan kanal tidak dikenal.");
  // A text of the owner's own exists on its one channel, so the automation goes on that channel.
  const sendBy = template.styleKey ? input.sendBy : (template.channel as AutomationSendBy);
  if (input.voucherProgramId) {
    const program = await getVoucherProgram(db, merchantId, input.voucherProgramId);
    if (!program) throw new CrmError("Voucher tidak ditemukan.", "not_found");
    if (program.sharedCode) throw new CrmError("Pesan otomatis membagikan voucher pribadi, bukan kode bersama.");
  }
  const values = {
    name: input.name.trim(),
    trigger: input.trigger,
    days: input.days,
    template_id: input.templateId,
    voucher_program_id: input.voucherProgramId,
    cooldown_days: input.cooldownDays,
    is_active: input.isActive,
    ...(sendBy ? { send_by: sendBy } : {}),
  };
  if (id) {
    const row = await db
      .updateTable("crm_automations")
      .set(values)
      .where("merchant_id", "=", merchantId)
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirst();
    if (!row) throw new CrmError("Pesan otomatis tidak ditemukan.", "not_found");
    return row.id;
  }
  return (
    await db
      .insertInto("crm_automations")
      .values({ merchant_id: merchantId, send_by: await defaultSendBy(db, merchantId), ...values })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
}

type AutomationRow = Awaited<ReturnType<typeof listAutomations>>[number];

/** True when this automation already reached the customer inside its cooldown. */
async function inCooldown(trx: CrmTx, automation: AutomationRow, customerId: string, now: Date): Promise<boolean> {
  if (automation.cooldownDays <= 0) return false;
  const since = new Date(now.getTime() - automation.cooldownDays * 86_400_000);
  const recent = await trx
    .selectFrom("crm_messages")
    .select("id")
    .where("automation_id", "=", automation.id)
    .where("customer_id", "=", customerId)
    .where("status", "not in", ["suppressed"])
    .where("created_at", ">", since)
    .executeTakeFirst();
  return Boolean(recent);
}

/**
 * WhatsApp tied to earning (QA M1 on #610, PM default): the thank-you with the points ("Kamu dapat
 * poin…", `first_order`), a new level and points about to expire go only to a number the guest proved
 * at some point (a WhatsApp code or the member QR, on Servana Order or at the till). A number only a
 * cashier typed, or a guest typed without logging in, gets no automatic WhatsApp from earning; it still
 * earns, and gets the struk the cashier sends on purpose. Birthdays and the lapsed-customer message are
 * not about earning and keep their own rules (a birth date the guest gave; promo consent).
 */
export const EARNING_TRIGGERS = ACCOUNT_TRIGGERS;

/** Exported for the gate's tests (tests/crm-earning-gate.test.ts). */
export async function hasProvenPhone(db: CrmConn, merchantId: string, customerId: string): Promise<boolean> {
  const row = await db
    .selectFrom("crm_identities")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("kind", "=", "phone")
    .where("verified_at", "is not", null)
    .executeTakeFirst();
  return Boolean(row);
}

/** The automation's text on one channel: its own template, or the same style's text on the other channel; null when there is none. */
async function templateOn(trx: CrmTx, merchantId: string, own: Template, channel: MessageChannel): Promise<Template | null> {
  if (own.channel === channel) return own;
  return own.styleKey ? ensureStyleTemplate(trx, merchantId, own.styleKey, channel) : null;
}

const voucherReasonOf = (trigger: AutomationTrigger): VoucherReason =>
  trigger === "birthday" ? "birthday" : trigger === "inactive" ? "winback" : trigger === "first_order" ? "welcome" : "automation";

/** Why WhatsApp could not take an automation's message, so its email may go instead (#540). */
const WHATSAPP_UNREACHABLE: ReadonlySet<SuppressedReason> = new Set<SuppressedReason>(["no_address", "no_consent", "not_messaged_first"]);

/** The dedupe key of an automation's email sent because WhatsApp could not reach the customer. */
const emailFallbackKey = (key: string) => `${key}:email`;

async function queueAutomation(
  trx: CrmTx,
  merchantId: string,
  automation: Pick<AutomationRow, "id" | "trigger" | "voucherProgramId">,
  template: Template,
  customerId: string,
  dedupeKey: string,
  now: Date,
  extraVars?: Partial<Record<TemplateVariable, string>>,
  sender?: string | SenderNames,
): Promise<EnqueueOutcome> {
  return enqueueMessage(trx, {
    merchantId,
    customerId,
    template,
    dedupeKey,
    now,
    automationId: automation.id,
    voucherProgramId: automation.voucherProgramId,
    voucherReason: voucherReasonOf(automation.trigger),
    extraVars,
    sender,
    // The yearly greeting is not a promo; the lapsed-customer automation is, and stays capped.
    skipPromoCap: automation.trigger === "birthday",
  });
}

/**
 * One occasion of an automation for one customer: one message at most, on the automation's channel
 * (#540, ADR-084). "WhatsApp, lalu email" tries WhatsApp first; its email goes only when WhatsApp has no
 * sender, no number, no promo consent or (for earning) no proven number. The cap, a cooldown or a
 * message already queued for the occasion stop both. A WhatsApp message that fails at send gets its
 * email from the dispatcher (`queueEmailAfterWhatsApp`).
 */
export async function fire(
  trx: CrmTx,
  merchantId: string,
  automation: AutomationRow,
  customerId: string,
  key: string,
  now: Date,
  extraVars?: Partial<Record<TemplateVariable, string>>,
  sender?: string | SenderNames,
): Promise<EnqueueOutcome | "cooldown" | "no_sender" | "unproven"> {
  if (await inCooldown(trx, automation, customerId, now)) return "cooldown";
  const own = await getTemplate(trx, merchantId, automation.templateId);
  if (!own) return "suppressed";
  const dedupeKey = `auto:${automation.id}:${customerId}:${key}`;
  const tryEmail = async (emailKey: string) => {
    const template = await templateOn(trx, merchantId, own, "email");
    if (!template) return "suppressed" as const;
    if (senderModes().email === "off") return "no_sender" as const;
    return queueAutomation(trx, merchantId, automation, template, customerId, emailKey, now, extraVars, sender);
  };
  if (automation.sendBy === "email") return tryEmail(dedupeKey);
  const fallback = automation.sendBy === "whatsapp_then_email";
  // The occasion already went by email: WhatsApp must not send it a second time. An email that was held
  // (no address yet) leaves the occasion to WhatsApp once it can send, as before email was offered.
  if (fallback) {
    const done = await trx
      .selectFrom("crm_messages")
      .select("id")
      .where("merchant_id", "=", merchantId)
      .where("dedupe_key", "=", emailFallbackKey(dedupeKey))
      .where("status", "!=", "suppressed")
      .executeTakeFirst();
    if (done) return "duplicate";
  }
  const whatsapp = await templateOn(trx, merchantId, own, "whatsapp");
  let outcome: EnqueueOutcome | "no_sender" | "unproven" = "suppressed";
  if (whatsapp) {
    if (EARNING_TRIGGERS.has(automation.trigger) && !(await hasProvenPhone(trx, merchantId, customerId))) outcome = "unproven";
    // An automation may be switched on before WhatsApp is connected (#544 point 4). Until then it queues
    // nothing: a birthday greeting held for weeks would otherwise go out late, all at once, the day the
    // sender is set up, and a queued promo would use up the customer's weekly cap with nothing sent.
    else if (senderModes().whatsapp === "off") outcome = "no_sender";
    else outcome = await queueAutomation(trx, merchantId, automation, whatsapp, customerId, dedupeKey, now, extraVars, sender);
  }
  if (!fallback || outcome === "queued" || outcome === "duplicate") return outcome;
  if (outcome === "suppressed" && whatsapp) {
    const row = await trx.selectFrom("crm_messages").select("suppressed_reason").where("merchant_id", "=", merchantId).where("dedupe_key", "=", dedupeKey).executeTakeFirst();
    // Held by the cap, a dead voucher or an inactive guest: email would be held the same way.
    if (!row?.suppressed_reason || !WHATSAPP_UNREACHABLE.has(row.suppressed_reason as SuppressedReason)) return outcome;
  }
  const email = await tryEmail(emailFallbackKey(dedupeKey));
  // Neither channel could take it: say why WhatsApp could not, as before email was offered.
  return email === "queued" || email === "duplicate" ? email : outcome;
}

/**
 * The email for an automation whose WhatsApp message failed at send or lost its promo consent while it
 * waited (#540, ADR-084): queued once, under the occasion's email key, only for "WhatsApp, lalu email".
 * The WhatsApp message's voucher is voided and the email issues its own. Nothing when the automation
 * goes otherwise, email has no sender, or the email was already decided.
 */
export async function queueEmailAfterWhatsApp(db: CrmConn, merchantId: string, messageId: string, now: Date): Promise<EnqueueOutcome | null> {
  if (senderModes().email === "off") return null;
  return inTransaction(db, async (trx) => {
    const row = await trx
      .selectFrom("crm_messages as m")
      .innerJoin("crm_automations as a", (join) => join.onRef("a.id", "=", "m.automation_id").onRef("a.merchant_id", "=", "m.merchant_id"))
      .select(["m.customer_id", "m.dedupe_key", "m.variables", "m.voucher_id", "m.status", "a.id", "a.trigger", "a.template_id", "a.voucher_program_id", "a.send_by"])
      .where("m.merchant_id", "=", merchantId)
      .where("m.id", "=", messageId)
      .where("m.channel", "=", "whatsapp")
      .executeTakeFirst();
    if (!row || row.send_by !== "whatsapp_then_email" || (row.status !== "failed" && row.status !== "suppressed")) return null;
    const own = await getTemplate(trx, merchantId, row.template_id);
    const template = own ? await templateOn(trx, merchantId, own, "email") : null;
    if (!template) return null;
    if (row.voucher_id) {
      await trx.updateTable("crm_vouchers").set({ status: "void" }).where("merchant_id", "=", merchantId).where("id", "=", row.voucher_id).where("status", "=", "active").execute();
    }
    // The occasion's own values (points about to expire, their date) and the sender it named.
    const stored = storedVariables(row.variables) ?? {};
    const extraVars: Partial<Record<TemplateVariable, string>> = {};
    for (const key of ["poin_hangus", "berlaku_sampai"] as const) if (stored[key] !== undefined) extraVars[key] = stored[key];
    const automation = { id: row.id, trigger: row.trigger as AutomationTrigger, voucherProgramId: row.voucher_program_id };
    return queueAutomation(trx, merchantId, automation, template, row.customer_id, emailFallbackKey(row.dedupe_key), now, extraVars, stored.cabang);
  });
}

/**
 * A table bill earns once, rebalanced as each of its rounds is applied (#611, ADR-081), so a message
 * queued on an earlier round can name the account as it was before the rest of the bill counted (QA
 * #664). The customer's messages not yet handed to a provider are filled again with the account now:
 * {{poin}} and {{tier}}, read from the customer row as enqueueMessage reads them (Hermes on #666). Only
 * when the queued text is what its template gives with the stored values: a text the owner edited
 * since, a style's fallback, or a style whose catalogue default changed since it was queued matches
 * none, and stays as it was queued, stale balance included; deliberate, never a guess at the text.
 */
export async function refreshQueuedAccount(trx: CrmTx, merchantId: string, customerId: string): Promise<number> {
  const customer = await trx
    .selectFrom("crm_customers as c")
    .leftJoin("crm_tiers as t", "t.id", "c.tier_id")
    .select(["c.points_balance", "t.name as tier_name"])
    .where("c.merchant_id", "=", merchantId)
    .where("c.id", "=", customerId)
    .executeTakeFirst();
  if (!customer) return 0;
  const account = { poin: new Intl.NumberFormat("id-ID").format(toInt(customer.points_balance)), tier: customer.tier_name ?? "" };
  const rows = await trx
    .selectFrom("crm_messages as m")
    .innerJoin("crm_message_templates as t", (join) => join.onRef("t.id", "=", "m.template_id").onRef("t.merchant_id", "=", "m.merchant_id"))
    .leftJoin("crm_automations as a", (join) => join.onRef("a.id", "=", "m.automation_id").onRef("a.merchant_id", "=", "m.merchant_id"))
    .select(["a.trigger", "m.id", "m.body", "m.subject", "m.variables", "t.style_key", "t.channel", "t.subject as template_subject", "t.body as template_body", "t.body_edited_at", "t.provider_template_name"])
    .where("m.merchant_id", "=", merchantId)
    .where("m.customer_id", "=", customerId)
    .where("m.status", "=", "queued")
    .where("m.claimed_at", "is", null)
    .where("m.attempts", "=", 0)
    .forUpdate("m")
    .execute();
  let refreshed = 0;
  for (const row of rows) {
    const vars = storedVariables(row.variables);
    if (!vars) continue;
    // A level-up message names the level it was queued for, and a later level queues its own, so only
    // its balance moves (Hermes on #669 and #671).
    const kept = row.trigger === "tier_upgraded" ? ["tier"] : [];
    const changed = (Object.keys(account) as (keyof typeof account)[]).filter((key) => !kept.includes(key) && vars[key] !== undefined && vars[key] !== account[key]);
    if (!changed.length) continue;
    const now = { ...vars, ...Object.fromEntries(changed.map((key) => [key, account[key]])) };
    const text = effectiveStyleText({ ...row, subject: row.template_subject, body: row.template_body });
    const fallback = row.style_key ? findStyle(row.style_key) : null;
    const source = [{ subject: row.template_subject, body: row.template_body }, text, ...(fallback ? [fallback] : [])].find((t) => renderTemplate(t.body, vars) === row.body);
    if (!source) continue;
    const subject = row.subject !== null && sentSubject(source.subject ?? null, vars) === row.subject ? sentSubject(source.subject ?? null, now) : row.subject;
    await trx
      .updateTable("crm_messages")
      .set({ body: renderTemplate(source.body, now), subject, variables: JSON.stringify(now) })
      .where("id", "=", row.id)
      .execute();
    refreshed++;
  }
  return refreshed;
}

/** Event-driven automations, called in the same transaction that applied an order. */
export async function onOrderApplied(
  trx: CrmTx,
  input: { merchantId: string; customerId: string; firstOrder: boolean; upgradedToTierIds: string[]; now: Date; senderName?: string },
): Promise<number> {
  if (!input.firstOrder && !input.upgradedToTierIds.length) return 0;
  const automations = (await listAutomations(trx, input.merchantId, true)).filter(
    (a) => a.trigger === "first_order" || a.trigger === "tier_upgraded",
  );
  let queued = 0;
  for (const automation of automations) {
    if (automation.trigger === "first_order" && input.firstOrder) {
      if ((await fire(trx, input.merchantId, automation, input.customerId, "first", input.now, undefined, input.senderName)) === "queued") queued++;
    }
    if (automation.trigger === "tier_upgraded") {
      for (const tierId of input.upgradedToTierIds) {
        if ((await fire(trx, input.merchantId, automation, input.customerId, `tier:${tierId}`, input.now, undefined, input.senderName)) === "queued") queued++;
      }
    }
  }
  return queued;
}

/**
 * Drops targets whose message for this occasion already exists, in a few set queries, so a tick
 * over thousands of lapsed or expiring members costs almost nothing once they have been handled.
 */
async function withoutAlreadyMessaged<T extends { id: string; key: string }>(db: CrmConn, merchantId: string, automationId: string, targets: T[]): Promise<T[]> {
  const keyOf = (t: T) => `auto:${automationId}:${t.id}:${t.key}`;
  const done = new Set<string>();
  for (let i = 0; i < targets.length; i += 5000) {
    // An occasion that went by email only (WhatsApp could not take it) is done too (#540).
    const keys = targets.slice(i, i + 5000).flatMap((t) => [keyOf(t), emailFallbackKey(keyOf(t))]);
    const rows = await db
      .selectFrom("crm_messages")
      .select(["dedupe_key", "status"])
      .where("merchant_id", "=", merchantId)
      .where("automation_id", "=", automationId)
      .where("dedupe_key", "in", keys)
      .execute();
    // A held fallback email does not close the occasion: WhatsApp may still take it (`fire`).
    for (const row of rows) if (!row.dedupe_key.endsWith(":email") || row.status !== "suppressed") done.add(row.dedupe_key);
  }
  return targets.filter((t) => !done.has(keyOf(t)) && !done.has(emailFallbackKey(keyOf(t))));
}

/** Time-based automations: birthdays, lapsed customers, points about to expire. Safe to run many times a day. */
export async function runScheduledAutomations(db: CrmConn, now: Date, senderNames?: SenderNamesLookup): Promise<number> {
  const automations = await db
    .selectFrom("crm_automations")
    .select(["merchant_id"])
    .distinct()
    .where("is_active", "=", true)
    .where("trigger", "in", ["birthday", "inactive", "points_expiring"])
    .execute();
  const today = localDate(now);
  let queued = 0;
  for (const { merchant_id: merchantId } of automations) {
    let sender: SenderNames | undefined;
    for (const automation of await listAutomations(db, merchantId, true)) {
      let targets: { id: string; key: string; vars?: Partial<Record<TemplateVariable, string>> }[] = [];
      if (automation.trigger === "birthday") {
        const rows = await db
          .selectFrom("crm_customers")
          .select("id")
          .where("merchant_id", "=", merchantId)
          .where("status", "=", "active")
          .where(sql<boolean>`extract(month from birth_date) = ${today.month} and extract(day from birth_date) = ${today.day}`)
          .execute();
        targets = rows.map((r) => ({ id: r.id, key: String(today.year) }));
      } else if (automation.trigger === "inactive") {
        const cutoff = new Date(now.getTime() - automation.days * 86_400_000);
        const rows = await db
          .selectFrom("crm_customers")
          .select(["id", "last_order_at"])
          .where("merchant_id", "=", merchantId)
          .where("status", "=", "active")
          .where("last_order_at", "<", cutoff)
          .execute();
        // One reminder per lapse: a new order starts a new lapse with a new key.
        targets = rows.map((r) => ({ id: r.id, key: `lapse:${r.last_order_at!.toISOString()}` }));
      } else if (automation.trigger === "points_expiring") {
        const horizon = new Date(now.getTime() + automation.days * 86_400_000);
        const rows = await db
          .selectFrom("crm_point_lots as l")
          .innerJoin("crm_customers as c", "c.id", "l.customer_id")
          .select(["l.customer_id", (eb) => eb.fn.min("l.expires_at").as("first_expiry"), (eb) => eb.fn.sum<string>("l.points_remaining").as("points")])
          .where("l.merchant_id", "=", merchantId)
          .where("c.status", "=", "active")
          .where("l.points_remaining", ">", 0)
          .where("l.expires_at", ">", now)
          .where("l.expires_at", "<=", horizon)
          .groupBy("l.customer_id")
          .execute();
        targets = rows.map((r) => {
          const expiry = new Date(r.first_expiry as unknown as string | Date);
          return {
            id: r.customer_id,
            key: `expiry:${expiry.toISOString().slice(0, 10)}`,
            vars: { poin_hangus: new Intl.NumberFormat("id-ID").format(toInt(r.points)), berlaku_sampai: formatDateId(expiry) },
          };
        });
      }
      targets = await withoutAlreadyMessaged(db, merchantId, automation.id, targets);
      if (targets.length && senderNames && !sender) sender = await senderNames(merchantId);
      for (let i = 0; i < targets.length; i += 200) {
        const batch = targets.slice(i, i + 200);
        const claimed = await inTransaction(db, async (trx) => {
          if (!(await claimMerchantMessaging(trx, merchantId))) return false;
          for (const target of batch) {
            if ((await fire(trx, merchantId, automation, target.id, target.key, now, target.vars, sender)) === "queued") queued++;
          }
          return true;
        });
        // Another tick is on this merchant; the dedupe keys let the next tick pick up what is left.
        if (!claimed) break;
      }
    }
  }
  return queued;
}

// ---------------------------------------------------------------- Delivery

const MAX_ATTEMPTS = 5;

/** How long a claimed message stays out of other workers' reach while it is being sent. */
const SEND_LEASE_MS = 10 * 60_000;
/** How long a message waiting for staff set-up (ProviderNotConfigured) waits before it is tried again. */
const NOT_CONFIGURED_RETRY_MS = 60 * 60_000;

/** The subject as sent: {{variables}} filled in, and any line break or control character a value brought made a space. */
export function sentSubject(subject: string | null, variables: Record<string, string> | null): string | null {
  if (subject === null) return null;
  return renderTemplate(subject, variables ?? {}).replace(/\p{Cc}+/gu, " ").replace(/ {2,}/g, " ").trim();
}

/** The code card stored with an email at enqueue, or null when there is none or it is malformed. */
function storedReward(value: unknown): EmailReward | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { sentence, code, summary } = parsed as Record<string, unknown>;
  return typeof sentence === "string" && typeof code === "string" && typeof summary === "string" && code ? { sentence, code, summary } : null;
}

/** The struk detail stored with an email at enqueue, or null when there is none or it cannot be drawn (no number, total or link). */
function storedReceipt(value: unknown): ReceiptDetail | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const detail = parsed as ReceiptDetail;
  return Array.isArray(detail.lines) && typeof detail.orderNo === "string" && typeof detail.link === "string" && !receiptDetailError(detail) ? detail : null;
}

/** The template variables stored with a message, or null when there are none or they are malformed. */
function storedVariables(value: unknown): Record<string, string> | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const out: Record<string, string> = {};
  for (const [key, text] of Object.entries(parsed as Record<string, unknown>)) if (typeof text === "string") out[key] = text;
  return out;
}

const logJson = (log: ProviderLog | undefined) => (log ? JSON.stringify(log) : null);

/**
 * Sends due messages through the sender. Messages are claimed in a short transaction (SKIP LOCKED,
 * then pushed back by a lease), so two workers never send the same one, and the provider is called
 * outside any transaction. Each outcome is written on its own, so one failed write never undoes the
 * others. A worker that dies mid-send leaves its messages to come back after the lease; the message
 * id goes to the provider as the idempotency key for that case. Only channels the sender delivers are
 * claimed; the others wait in the queue. A provider that says a retry cannot help fails the message
 * at once. The redacted request and response of the last attempt are kept on the message.
 */
/** What sending email needs beyond the queue (#535): who the merchant is, and the settings for unsubscribe links. */
export interface EmailDispatch {
  sender?: EmailSenderLookup;
  env?: Record<string, string | undefined>;
  /** The platform email budget from Servana Admin (the tick resolves it; CRM may not read platform tables, ADR-018). Absent: the old environment variables. */
  budget?: { limit: number; reserve: number };
  /**
   * The OpenWA guards for WhatsApp promos (ADR-071). The tick passes them whenever WhatsApp is live;
   * without them (the development fake) promos are not paced.
   */
  whatsAppGuard?: WhatsAppGuard | null;
  /**
   * The owner's test lists (ADR-079). A test customer's message goes only to an address on its
   * merchant's list; without this lookup no test customer is written to at all.
   */
  testList?: TestListLookup;
  /** For the merchants' own OpenWA numbers (ADR-091); tests pass a fake one. */
  transport?: HttpTransport;
}

/** The guest replied STOP SEMUA on WhatsApp: account messages (receipts, points, levels) are held (#625). */
async function accountMessagesStopped(db: CrmConn, merchantId: string, customerId: string, channel: string, purpose: string): Promise<boolean> {
  if (channel !== "whatsapp" || purpose !== "transactional") return false;
  const row = await db
    .selectFrom("crm_current_consents")
    .select("granted")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("channel", "=", "whatsapp")
    .where("purpose", "=", "account")
    .executeTakeFirst();
  return row !== undefined && !row.granted;
}

/**
 * Why a queued message may no longer go out, checked again just before sending (#535): consent can be
 * withdrawn, and an address can bounce or complain, after the message was queued.
 */
async function sendBlockedReason(
  db: CrmConn,
  message: {
    id?: string;
    merchant_id: string;
    customer_id: string;
    channel: string;
    purpose: string;
    to_address: string | null;
    voucher_id?: string | null;
    campaign_id?: string | null;
    automation_id?: string | null;
    created_at?: Date;
    customer_is_test?: boolean | null;
  },
  now: Date,
  testList?: TestListLookup,
  /** WhatsApp is live: a promo then goes only to a number that wrote to ours first (ADR-071). */
  requireInbound = false,
): Promise<SuppressedReason | null> {
  const optIn = needsPromoConsent(message);
  // A test customer is written to only at an address on the owner's test list, read now: the list can
  // change after the message was queued (ADR-079).
  if (message.customer_is_test && !onTestList(testList ? await testList(message.merchant_id) : null, message.channel, message.to_address)) {
    return "test_customer";
  }
  if (message.campaign_id && message.purpose === "marketing" && message.id && (await promoExpiredNow(db, message.id, now))) return "promo_expired";
  // The queue spans days once the anti-ban guards throttle promos (ADR-071), so a voucher that was live
  // when the row was queued can be dead when it finally goes: the guest would show a dead code at the
  // till. Check it here, at the last moment before the provider, not at enqueue.
  if (message.voucher_id) {
    const voucher = await db
      .selectFrom("crm_vouchers")
      .select(["status", "expires_at"])
      .where("id", "=", message.voucher_id)
      .where("merchant_id", "=", message.merchant_id)
      .executeTakeFirst();
    if (!voucher || voucher.status !== "active" || voucher.expires_at <= now) return "voucher_unavailable";
  }
  if (await accountMessagesStopped(db, message.merchant_id, message.customer_id, message.channel, message.purpose)) return "account_stopped";
  if (optIn) {
    const consent = await db
      .selectFrom("crm_current_consents")
      .select("granted")
      .where("merchant_id", "=", message.merchant_id)
      .where("customer_id", "=", message.customer_id)
      .where("channel", "=", message.channel)
      .where("purpose", "=", "marketing")
      .executeTakeFirst();
    if (!consent?.granted) return "no_consent";
  }
  // A test copy goes to the owner's own listed number, which may not have written yet (ADR-079).
  if (requireInbound && !message.customer_is_test && message.channel === "whatsapp" && message.purpose === "marketing" && !(await wroteFirst(db, message.to_address, now))) return "not_messaged_first";
  // Still an address the guest confirmed: an erasure or a merge can take it away while it waits (ADR-082).
  if (message.channel === "email" && optIn && message.to_address && !message.customer_is_test) {
    const confirmed = await db
      .selectFrom("crm_identities")
      .select("id")
      .where("merchant_id", "=", message.merchant_id)
      .where("customer_id", "=", message.customer_id)
      .where("kind", "=", "email")
      .where("value", "=", message.to_address)
      .where("verified_at", "is not", null)
      .executeTakeFirst();
    if (!confirmed) return "email_unconfirmed";
  }
  if (message.channel === "email" && message.to_address) {
    return emailBlockedReason(db, message.merchant_id, message.to_address, optIn ? "marketing" : "transactional");
  }
  return null;
}

/**
 * The footer identity: the store the customer last ordered at, else the oldest active store (#535).
 * `lastStoreId`, when the caller read it already (the dispatcher's claim), saves the query.
 */
export async function emailIdentity(db: CrmConn, info: EmailSender | null, merchantId: string, customerId: string, lastStoreId?: string | null): Promise<EmailIdentity> {
  if (!info) return { senderName: UNKNOWN_SENDER_NAME, address: null, contact: null };
  const last =
    lastStoreId !== undefined
      ? { store_id: lastStoreId }
      : await db
          .selectFrom("crm_orders")
          .select("store_id")
          .where("merchant_id", "=", merchantId)
          .where("customer_id", "=", customerId)
          .orderBy("ordered_at", "desc")
          .limit(1)
          .executeTakeFirst();
  const storeId = last?.store_id && info.stores[last.store_id] ? last.store_id : info.firstStoreId;
  const store = storeId ? info.stores[storeId] : undefined;
  return { senderName: senderNameFor(info.names, storeId), address: store?.address ?? null, contact: store?.phone ?? null };
}

/**
 * When a queued campaign promo stops trying (#593, PM CRM option A). It becomes "Kedaluwarsa, tidak
 * dikirim", which is not a failure:
 * - a WhatsApp promo after 24 hours of WhatsApp being off or disconnected since it was queued
 *   (`crm_whatsapp_offline_periods`): it would otherwise reach guests days late, when WhatsApp
 *   connects. Time held back by the daily limit or the send hours does not count. A merchant whose
 *   own number is connected keeps its promos, since that number sends them (ADR-091, D15);
 * - a promo with a voucher once the voucher has expired: the code would be dead at the till;
 * - a promo without a voucher 7 days after it was queued.
 */
export const PROMO_OFFLINE_HOURS = 24;
export { PROMO_NO_VOUCHER_DAYS };

/** Seconds WhatsApp was off or disconnected between `m.created_at` and `now`. */
function offlineSecondsSince(now: Date) {
  return sql<number>`(
    SELECT coalesce(sum(extract(epoch FROM least(coalesce(p.ended_at, ${now}), ${now}) - greatest(p.started_at, m.created_at))), 0)
    FROM crm_whatsapp_offline_periods p
    WHERE coalesce(p.ended_at, ${now}) > m.created_at AND p.started_at < ${now}
  )`;
}

/**
 * The expiry rule above, on `crm_messages as m`. The offline periods are the shared number's, so the
 * 24-hour rule applies only while the merchant's own number is not up either (ADR-091, D15): a merchant
 * whose own number is connected keeps its promos waiting for the shared number.
 */
function promoExpiredCondition(now: Date) {
  return sql<boolean>`(
    (m.voucher_id IS NULL AND m.created_at <= ${new Date(now.getTime() - PROMO_NO_VOUCHER_DAYS * 86_400_000)})
    OR EXISTS (SELECT 1 FROM crm_vouchers v WHERE v.id = m.voucher_id AND v.merchant_id = m.merchant_id AND v.expires_at <= ${now})
    OR (${sql.ref("m.channel")} = 'whatsapp' AND ${offlineSecondsSince(now)} >= ${PROMO_OFFLINE_HOURS * 3600} AND NOT ${ownNumberUp("m.merchant_id", now)})
  )`;
}

/** Whether one queued campaign promo has expired now; asked again at send for a claimed message. */
async function promoExpiredNow(db: CrmConn, messageId: string, now: Date): Promise<boolean> {
  const row = await db
    .selectFrom("crm_messages as m")
    .select("m.id")
    .where("m.id", "=", messageId)
    .where(promoExpiredCondition(now))
    .executeTakeFirst();
  return Boolean(row);
}

/**
 * Opens a period when WhatsApp cannot send (no sender, or the session is down) and closes it when it
 * can again. Called on every dispatch tick, before expiry is decided.
 */
export async function recordWhatsAppAvailability(db: CrmConn, online: boolean, now: Date): Promise<void> {
  if (online) {
    await db.updateTable("crm_whatsapp_offline_periods").set({ ended_at: now }).where("ended_at", "is", null).where("started_at", "<=", now).execute();
  } else {
    await db.insertInto("crm_whatsapp_offline_periods").values({ started_at: now }).onConflict((oc) => oc.expression(sql`(true)`).where("ended_at", "is", null).doNothing()).execute();
  }
}

/** Whether WhatsApp can send now: a sender for it, and its session not paused as disconnected. */
async function whatsAppOnline(db: CrmConn, sender: MessageSender | null, guard: WhatsAppGuard | null, now: Date): Promise<boolean> {
  if (!sender?.channels.includes("whatsapp")) return false;
  if (!guard) return true;
  // The shared number is also down when its channel row says so (ADR-091); a merchant's own number is asked per message.
  const row = await sharedChannelRow(db as unknown as Kysely<DB>, guard.senderKey);
  if (row && row.state !== "connected") return false;
  const state = await db.selectFrom("crm_whatsapp_senders").select(["paused_until", "paused_reason"]).where("sender_key", "=", guard.senderKey).executeTakeFirst();
  return !(state?.paused_reason === "session_down" && state.paused_until && state.paused_until > now);
}

/**
 * Marks every campaign promo still queued and untaken that has expired (`promoExpiredCondition`), and
 * voids the vouchers made for them, as cancelling does. Runs on each dispatch tick, with or without a
 * sender, so the status says so before WhatsApp connects. A message the sender already took is
 * checked again at send (`sendBlockedReason`).
 */
export async function expireStalePromos(db: CrmConn, now: Date): Promise<number> {
  return inTransaction(db, async (trx) => {
    const expired = await trx
      .updateTable("crm_messages as m")
      .set({ status: "suppressed", suppressed_reason: "promo_expired" satisfies SuppressedReason, error: null })
      .where("m.status", "=", "queued")
      .where("m.purpose", "=", "marketing")
      .where("m.campaign_id", "is not", null)
      .where("m.claimed_at", "is", null)
      .where(promoExpiredCondition(now))
      .returning(["m.merchant_id", "m.voucher_id"])
      .execute();
    const byMerchant = new Map<string, string[]>();
    for (const m of expired) if (m.voucher_id) byMerchant.set(m.merchant_id, [...(byMerchant.get(m.merchant_id) ?? []), m.voucher_id]);
    for (const [merchantId, voucherIds] of byMerchant) {
      await voidUnusedVouchers(trx, merchantId, voucherIds);
    }
    return expired.length;
  });
}

/**
 * Guarded WhatsApp promos whose guest withdrew WhatsApp promo consent while they waited (#686). The
 * number's promo turn passes them over so they spend no slot of the day (`takePromoTurn`), so dispatch
 * never sees them: without this they would stay queued for good. They are held as `no_consent` here,
 * without reaching WhatsApp or taking a turn, and an automation under "WhatsApp, lalu email" queues its
 * email (`queueEmailAfterWhatsApp`), as the unguarded path does at dispatch.
 */
async function closeWithdrawnWhatsAppPromos(db: CrmConn, now: Date, limit = 500): Promise<void> {
  const closed = await inTransaction(db, async (trx) => {
    const ids = await trx
      .selectFrom("crm_messages as m")
      .select("m.id")
      .where("m.status", "=", "queued")
      .where("m.channel", "=", "whatsapp")
      .where("m.purpose", "=", "marketing")
      .where("m.send_after", "<=", now)
      // A claimed row may already have reached WhatsApp, so it is not rewritten here, as in
      // `expireStalePromos` (Hermes on #685).
      .where("m.claimed_at", "is", null)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("crm_current_consents as c")
              .select("c.customer_id")
              .whereRef("c.merchant_id", "=", "m.merchant_id")
              .whereRef("c.customer_id", "=", "m.customer_id")
              .where("c.channel", "=", "whatsapp")
              .where("c.purpose", "=", "marketing")
              .where("c.granted", "=", true),
          ),
        ),
      )
      .limit(limit)
      .forUpdate("m")
      .skipLocked()
      .execute();
    if (!ids.length) return [];
    return trx
      .updateTable("crm_messages")
      .set({ status: "suppressed", suppressed_reason: "no_consent", error: null })
      .where("id", "in", ids.map((r) => r.id))
      .where("status", "=", "queued")
      .returning(["id", "merchant_id", "automation_id"])
      .execute();
  });
  for (const row of closed) if (row.automation_id) await queueEmailAfterWhatsApp(db, row.merchant_id, row.id, now);
}

/**
 * Guarded WhatsApp promos to a number that did not write to ours in the last 90 days (ADR-071). The
 * number's promo turn skips them, so, as with withdrawn consent, they are closed here instead of waiting
 * for good. An automation under "WhatsApp, lalu email" falls back to its email. Never reaches WhatsApp.
 */
async function closeUnsolicitedWhatsAppPromos(db: CrmConn, now: Date, limit = 500): Promise<void> {
  const since = new Date(now.getTime() - PROMO_REPLY_WINDOW_DAYS * 86_400_000);
  const closed = await inTransaction(db, async (trx) => {
    const ids = await trx
      .selectFrom("crm_messages as m")
      .select("m.id")
      .where("m.status", "=", "queued")
      .where("m.channel", "=", "whatsapp")
      .where("m.purpose", "=", "marketing")
      .where("m.send_after", "<=", now)
      .where("m.claimed_at", "is", null)
      // The owner's test copies are not held by this rule (ADR-079).
      .where((eb) => eb.not(eb.exists(eb.selectFrom("crm_customers as c").select("c.id").whereRef("c.merchant_id", "=", "m.merchant_id").whereRef("c.id", "=", "m.customer_id").where("c.is_test", "=", true))))
      .where((eb) => eb.not(eb.exists(eb.selectFrom("crm_whatsapp_contacts as w").select("w.phone").whereRef("w.phone", "=", "m.to_address").where("w.last_inbound_at", ">", since))))
      .limit(limit)
      .forUpdate("m")
      .skipLocked()
      .execute();
    if (!ids.length) return [];
    return trx
      .updateTable("crm_messages")
      .set({ status: "suppressed", suppressed_reason: "not_messaged_first" satisfies SuppressedReason, error: null })
      .where("id", "in", ids.map((r) => r.id))
      .where("status", "=", "queued")
      .returning(["id", "merchant_id", "automation_id", "voucher_id"])
      .execute();
  });
  const byMerchant = new Map<string, string[]>();
  for (const row of closed) if (row.voucher_id) byMerchant.set(row.merchant_id, [...(byMerchant.get(row.merchant_id) ?? []), row.voucher_id]);
  for (const [merchantId, voucherIds] of byMerchant) await voidUnusedVouchers(db, merchantId, voucherIds);
  for (const row of closed) if (row.automation_id) await queueEmailAfterWhatsApp(db, row.merchant_id, row.id, now);
}

export async function dispatchDueMessages(
  db: CrmConn,
  sender: MessageSender | null,
  now: Date,
  limit = 100,
  email: EmailDispatch = {},
): Promise<{ sent: number; failed: number; waiting: number }> {
  const env = email.env ?? process.env;
  const base = openWaConfig(env);
  const shared = email.whatsAppGuard ?? null;
  // The shared number's channel, so its turns and the messages it carries are told apart from a merchant's own (ADR-091).
  const sharedRow = shared ? await sharedChannelRow(db as unknown as Kysely<DB>, shared.senderKey) : undefined;
  const guard = shared && sharedRow ? { ...shared, channelId: sharedRow.id } : shared;
  await recordWhatsAppAvailability(db, await whatsAppOnline(db, sender, guard, now), now);
  await expireStalePromos(db, now);
  if (!sender || sender.channels.length === 0) return { sent: 0, failed: 0, waiting: 0 };
  // A guarded WhatsApp promo that lost its consent never gets a turn, so it is closed here (#686).
  if (guard && sender.channels.includes("whatsapp")) {
    await closeWithdrawnWhatsAppPromos(db, now);
    await closeUnsolicitedWhatsAppPromos(db, now);
  }
  // Asked outside the claim's transaction: it may call OpenWA when a pause has run out.
  // One promo turn per number that can send: the shared one (when its channel is connected) and each merchant's own.
  const turns: { guard: WhatsAppGuard; scope: PromoScope }[] = [];
  if (guard && base && sender.channels.includes("whatsapp")) {
    if (!sharedRow || sharedRow.state === "connected") turns.push({ guard, scope: { kind: "shared" } });
    for (const own of await upOwnChannels(db as unknown as Kysely<DB>, now)) {
      turns.push({ guard: ownGuard(base, own.sessionId, own.id, guard, env, email.transport), scope: { kind: "merchant", merchantId: own.merchantId } });
    }
  } else if (guard && sender.channels.includes("whatsapp")) turns.push({ guard, scope: { kind: "shared" } });
  const allowedTurns: typeof turns = [];
  for (const turn of turns) if (await promoTurnAllowed(db, turn.guard, now)) allowedTurns.push(turn);
  // A merchant whose day of promo email refused too much sends none now (#674, ADR-083). Its promos
  // wait unclaimed: still queued, not failed, and only their own expiry can end them.
  const pausedEmail = await pausedEmailPromoMerchants(db, now);
  const due = await inTransaction(db, async (trx) => {
    const claimable = () =>
      trx
        .selectFrom("crm_messages as m")
        .innerJoin("crm_message_templates as t", "t.id", "m.template_id")
        .select([
          "m.id",
          "m.merchant_id",
          "m.customer_id",
          "m.channel",
          "m.purpose",
          "m.to_address",
          "m.body",
          "m.variables",
          "m.attempts",
          "m.subject as queued_subject",
          "m.reward",
          "m.receipt",
          "t.subject",
          "t.body as template_body",
          "t.provider_template_name",
          "t.provider_variables",
          "t.style_key",
          "t.body_edited_at",
          // Needed at dispatch: the queue can span days, and a voucher that died meanwhile must not go out.
          "m.voucher_id",
          // An expired promo does not go out at all (#593, `promoExpiredCondition`).
          "m.campaign_id",
          // An automatic email keeps the promo rules (#540, ADR-084); a failed WhatsApp one may fall back to email.
          "m.automation_id",
          "m.created_at",
          // A test customer's message passes the test list first (ADR-079).
          sql<boolean | null>`(SELECT c.is_test FROM crm_customers c WHERE c.merchant_id = m.merchant_id AND c.id = m.customer_id)`.as("customer_is_test"),
          // The guest's branch, for an email promo's send hours (ADR-082) and an email's footer, read here and not once per message (Hermes on #673).
          // Email only: a WhatsApp row never reads it (Hermes on #675).
          sql<string | null>`CASE WHEN m.channel = 'email' THEN (SELECT o.store_id FROM crm_orders o WHERE o.merchant_id = m.merchant_id AND o.customer_id = m.customer_id ORDER BY o.ordered_at DESC LIMIT 1) END`.as("last_store_id"),
        ]);
    let batch = claimable().where("m.status", "=", "queued").where("m.send_after", "<=", now).where("m.channel", "in", [...sender.channels]);
    // Guarded WhatsApp promos come only through the number's promo turn below, one at a time.
    if (guard) batch = batch.where((eb) => eb.not(eb.and([eb("m.channel", "=", "whatsapp"), eb("m.purpose", "=", "marketing")])));
    // A paused merchant's email promos and automatic emails wait, as the WhatsApp ones do (#674, ADR-083, ADR-084).
    if (pausedEmail.length) {
      batch = batch.where((eb) =>
        eb.not(
          eb.and([
            eb("m.channel", "=", "email"),
            eb.or([eb("m.purpose", "=", "marketing"), eb("m.automation_id", "is not", null)]),
            eb("m.merchant_id", "in", pausedEmail),
          ]),
        ),
      );
    }
    const rows = await batch
      // Receipts, codes and account messages first: a promo never delays them (ADR-071).
      .orderBy(sql`m.purpose = 'marketing'`)
      .orderBy("m.send_after")
      // The same send time: oldest first, so the order is the same on every run.
      .orderBy("m.created_at")
      .orderBy("m.id")
      .limit(limit)
      .forUpdate("m")
      .skipLocked()
      .execute();
    for (const turn of allowedTurns) {
      const promoId = await takePromoTurn(trx, turn.guard, now, 100, turn.scope);
      if (promoId) rows.push(...(await claimable().where("m.id", "=", promoId).execute()));
    }
    if (rows.length) {
      // claimed_at marks the point of no return for staff: from here the message may reach the
      // provider, so "Batalkan" no longer withdraws it (ADR-069). The first claim's time is kept.
      await trx
        .updateTable("crm_messages")
        .set((eb) => ({ send_after: new Date(now.getTime() + SEND_LEASE_MS), claimed_at: eb.fn.coalesce("claimed_at", eb.val(now)) }))
        .where("id", "in", rows.map((r) => r.id))
        .execute();
    }
    return rows;
  });

  let sent = 0;
  let failed = 0;
  let waiting = 0;
  const senders = new Map<string, Promise<EmailSender | null>>();
  const zoneOf = branchZones(guard);
  // The platform's emails a day (Resend's plan), struks first: a promo may use only what the struk reserve leaves.
  const budget = email.budget ?? emailBudget(env);
  for (const message of due) {
    const blocked = await sendBlockedReason(db, message, now, email.testList, Boolean(guard));
    if (blocked) {
      await db.updateTable("crm_messages").set({ status: "suppressed", suppressed_reason: blocked, error: null }).where("id", "=", message.id).where("status", "=", "queued").execute();
      // An expired promo's voucher is withdrawn with it, as cancelling does; so is a test copy's that
      // is held for an address off the test list (ADR-079), so no live code is left on a message never sent.
      if ((blocked === "promo_expired" || blocked === "test_customer") && message.voucher_id) {
        await voidUnusedVouchers(db, message.merchant_id, [message.voucher_id]);
      }
      // A guarded WhatsApp promo only comes here through the number's turn. A test copy held for an
      // address off the list never reached WhatsApp, so it gives the day's slot back (ADR-079).
      if (blocked === "test_customer" && guard && message.channel === "whatsapp" && message.purpose === "marketing") await returnPromoTurn(db, guard, now);
      // The guest withdrew WhatsApp promo consent while it waited: "WhatsApp, lalu email" tries email (#540).
      if ((blocked === "no_consent" || blocked === "not_messaged_first") && message.automation_id && message.channel === "whatsapp") await queueEmailAfterWhatsApp(db, message.merchant_id, message.id, now);
      continue;
    }
    // Email promos and automatic emails keep the WhatsApp promo hours (09.00–20.00 in the guest's branch
    // time, ADR-082, ADR-084): they are not mailed at night. A promo waits unclaimed, so "Batalkan" still withdraws it.
    const optInEmail = message.channel === "email" && needsPromoConsent(message);
    if (optInEmail) {
      const config = guard?.config ?? waGuardConfig(env);
      const zone = await zoneOf(message.merchant_id, message.last_store_id);
      if (!inSendHours(config, now, zone)) {
        await db
          .updateTable("crm_messages")
          .set({ send_after: nextSendStart(config, now, zone).at, ...(message.attempts === 0 ? { claimed_at: null } : {}) })
          .where("id", "=", message.id)
          .where("status", "=", "queued")
          .execute();
        continue;
      }
    }
    let body = message.body ?? "";
    const whatsAppPromo = message.channel === "whatsapp" && message.purpose === "marketing";
    // The system line the owner cannot remove; never on receipts, codes or account messages.
    if (whatsAppPromo) body = withStopLine(body);
    // The template's effective text (#539): a style row nobody edited reads the current default.
    const template = effectiveStyleText({ ...message, body: message.template_body });
    const variables = storedVariables(message.variables);
    // Queued since #539 PR 2: the subject rendered at enqueue. Older rows read the template's, as before.
    let subject = message.queued_subject ?? sentSubject(template.subject, variables);
    let envelope: OutgoingMessage["email"] = null;
    // What `subject_replaced_from` gets when the subject went out replaced (#676): the subject as it was
    // queued, or "pengirim: <nama>" when the sender's name named the reward.
    let replacedFrom: string | null = null;
    if (message.channel === "email") {
      // A struk whose detail cannot be drawn (no number, total or link) is never sent as a bare sentence.
      if (message.receipt != null && !storedReceipt(message.receipt)) {
        await db.updateTable("crm_messages").set({ status: "failed", error: "Struk tanpa nomor, total, atau tautan; tidak dikirim." }).where("id", "=", message.id).where("status", "=", "queued").execute();
        failed++;
        continue;
      }
      // Counted from the database before each email, not once per pass: a second pass running at the same time (cron and a manual run) has its sends in the count.
      // shortcut: the count and the send are not one atomic step, so two passes can still overrun the day by the few emails in flight between them; a provider limit, not a promise to a guest.
      if (!emailAllowed(message.receipt != null ? "receipt" : "other", await emailsSentToday(db, now), budget)) {
        // Nothing reached the provider in this pass: it waits for tomorrow with the reason in its history, and staff may still withdraw it, also after an earlier attempt.
        await db
          .updateTable("crm_messages")
          .set({ error: EMAIL_BUDGET_WAIT, send_after: nextUtcDay(now), claimed_at: null })
          .where("id", "=", message.id)
          .where("status", "=", "queued")
          .execute();
        waiting++;
        continue;
      }
      if (!senders.has(message.merchant_id)) senders.set(message.merchant_id, email.sender ? email.sender(message.merchant_id) : Promise.resolve(null));
      const info = await senders.get(message.merchant_id)!;
      const identity = await emailIdentity(db, info, message.merchant_id, message.customer_id, message.last_store_id);
      const token = signUnsubscribeToken({ merchantId: message.merchant_id, customerId: message.customer_id, channel: "email" }, env);
      const base = emailPublicBaseUrl(env);
      const links = token && base ? unsubscribeLinks(base, token) : null;
      // An automatic email goes as a promo: the subject rule, the unsubscribe footer and headers (ADR-084).
      const purpose = optInEmail ? "marketing" : "transactional";
      // The last guard of the rule of 20 Oct, on the subject as written out (a text saved or queued before
      // the rule, or a value that brought a word in): the neutral subject goes instead (PM CRM on #673).
      if (purpose === "marketing") {
        // A sender name with one of the words gets the plain one; the row keeps what went out and why: the
        // queued subject, or "pengirim: <nama>" when the sender's name was the cause, so the promo's result
        // can say the subject was replaced (Hermes on #675, #676, #680).
        const out = outgoingPromoSubject(subject, identity.senderName);
        replacedFrom = out.from;
        subject = out.subject;
      }
      if (purpose === "marketing" && !links) {
        // No unsubscribe link can be made yet: the live sender keeps the promo queued (ProviderNotConfigured).
        envelope = { fromName: identity.senderName, headers: {} };
      } else {
        const built = composeEmail({
          purpose,
          subject: subject ?? "",
          body,
          identity,
          unsubscribe: links,
          brand: info?.brand,
          orderUrl: info?.orderUrl,
          reward: storedReward(message.reward),
          receipt: storedReceipt(message.receipt),
        });
        body = built.text;
        envelope = { fromName: identity.senderName, headers: built.headers, html: built.html };
      }
    }
    let result: SendResult;
    let via: Extract<Chosen, { ok: true }> | null = null;
    try {
      if (message.channel === "whatsapp") {
        // Asked per message, so the numbers' newest state decides (ADR-091). A promo that took a turn was already
        // matched to its number; this also covers receipts, codes and account messages.
        const chosen = await chooseSender(
          db,
          { merchantId: message.merchant_id, purpose: whatsAppPromo ? "marketing" : "transactional", kind: whatsAppPromo ? (message.automation_id ? "automation" : "promo") : "receipt", now },
          { shared: { sender, guard }, env, transport: email.transport },
        );
        // Neither number can carry it: it waits, no attempt used (the 24 hours of D15 are counted by the tick).
        // A pause is not a missing connection: the owner reads this text in the message history.
        if (!chosen.ok) throw new ProviderNotConfigured(chosen.reason === "paused" ? PROMO_PAUSED : "WhatsApp belum tersambung. Pesan menunggu sampai nomor pengirim tersambung.");
        via = chosen;
        await db.updateTable("crm_messages").set({ channel_id: chosen.channelId }).where("id", "=", message.id).execute();
      }
      result = await (via?.sender ?? sender).send({
        id: message.id,
        channel: message.channel as MessageChannel,
        to: message.to_address!,
        subject,
        body,
        purpose: message.purpose === "marketing" ? "marketing" : "transactional",
        email: envelope,
        providerTemplateName: message.provider_template_name,
        variables,
        // The template's order, else the order of first use in its body (the rendered body has no {{ }}).
        providerVariables: message.provider_variables?.length ? message.provider_variables : templateVariables(template.body),
      });
    } catch (error) {
      if (error instanceof ProviderNotConfigured) {
        // Waiting for staff to finish the set-up: kept in the queue with the reason, no attempt used.
        // Nothing reached the provider, so staff may still withdraw it, unless an earlier attempt did.
        await db
          .updateTable("crm_messages")
          .set({
            error: error.message.slice(0, 500),
            send_after: new Date(now.getTime() + NOT_CONFIGURED_RETRY_MS),
            ...(message.attempts === 0 ? { claimed_at: null } : {}),
          })
          .where("id", "=", message.id)
          .where("status", "=", "queued")
          .execute();
        waiting++;
        continue;
      }
      const attempts = message.attempts + 1;
      const giveUp = attempts >= MAX_ATTEMPTS || (error instanceof ProviderError && !error.retryable);
      await db
        .updateTable("crm_messages")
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
      // Counted after the message's own row, so a failed count never leaves a message unrecorded.
      const counted = via?.guard ?? guard;
      if (counted && message.channel === "whatsapp") await recordWhatsAppOutcome(db, counted, error instanceof OpenWaSessionDown ? "session_down" : "failed", now);
      // A WhatsApp automation that gave up tries its email under "WhatsApp, lalu email" (#540).
      if (giveUp && message.automation_id && message.channel === "whatsapp") await queueEmailAfterWhatsApp(db, message.merchant_id, message.id, now);
      if (giveUp) failed++;
      continue;
    }
    const delivered = {
      status: "sent",
      sent_at: now,
      cost: result.cost ?? 0,
      attempts: message.attempts + 1,
      error: null,
      provider_log: logJson(result.log),
      // The history shows the promo as it went, stop line included.
      ...(whatsAppPromo ? { body } : {}),
      // The row says the subject that went out and the one it replaced, written with the send itself (Hermes on #675, #676).
      ...(replacedFrom !== null ? { subject, subject_replaced_from: replacedFrom } : {}),
    } as const;
    try {
      await db
        .updateTable("crm_messages")
        .set({ ...delivered, provider_message_id: result.providerMessageId })
        .where("id", "=", message.id)
        .execute();
    } catch {
      // The provider did send it, so it must not go back to the queue. Keep the send, drop the id
      // the database refused (for example one the provider reused).
      await db
        .updateTable("crm_messages")
        .set({ ...delivered, error: `provider id not stored: ${String(result.providerMessageId).slice(0, 200)}` })
        .where("id", "=", message.id)
        .execute();
    }
    // After the sent row is written: a failed count must never send the message again.
    const counted = via?.guard ?? guard;
    if (counted && message.channel === "whatsapp") await recordWhatsAppOutcome(db, counted, "sent", now);
    sent++;
  }
  return { sent, failed, waiting };
}

const DELIVERY_ORDER = ["sent", "delivered", "read"] as const;

/** Applies a provider delivery receipt. Receipts arrive out of order, so status only moves forward. */
export async function recordDeliveryStatus(
  db: CrmConn,
  input: { channel: MessageChannel; providerMessageId: string; status: "sent" | "delivered" | "read" | "failed"; error?: string },
): Promise<boolean> {
  const row = await db
    .selectFrom("crm_messages")
    .select(["id", "status"])
    .where("channel", "=", input.channel)
    .where("provider_message_id", "=", input.providerMessageId)
    .executeTakeFirst();
  if (!row) return false;
  if (input.status === "failed") {
    if (row.status === "read" || row.status === "delivered") return false;
    await db.updateTable("crm_messages").set({ status: "failed", error: input.error?.slice(0, 500) ?? null }).where("id", "=", row.id).execute();
    return true;
  }
  const current = DELIVERY_ORDER.indexOf(row.status as (typeof DELIVERY_ORDER)[number]);
  if (current === -1 || DELIVERY_ORDER.indexOf(input.status) <= current) return false;
  await db.updateTable("crm_messages").set({ status: input.status }).where("id", "=", row.id).execute();
  return true;
}

/**
 * The latest messages the automations sent or held, for Pesan otomatis: what each was, to whom, by which
 * channel and where it stands. The channel is the row's own (`crm_messages.channel`), so a "WhatsApp, lalu
 * email" occasion shows the channel it really went by (#540). Guests only: a test customer's copy is not
 * a message to a guest (ADR-079).
 */
export async function listAutomationMessages(db: CrmConn, merchantId: string, limit = 15) {
  const rows = await db
    .selectFrom("crm_messages as m")
    .innerJoin("crm_automations as a", (join) => join.onRef("a.id", "=", "m.automation_id").onRef("a.merchant_id", "=", "m.merchant_id"))
    .innerJoin("crm_customers as c", (join) => join.onRef("c.id", "=", "m.customer_id").onRef("c.merchant_id", "=", "m.merchant_id"))
    .select(["m.id", "m.channel", "m.status", "m.suppressed_reason", "m.created_at", "m.to_address", "a.name as automation_name", "c.full_name"])
    .where("m.merchant_id", "=", merchantId)
    .where("c.is_test", "=", false)
    .orderBy("m.created_at", "desc")
    .orderBy("m.id")
    .limit(limit)
    .execute();
  return rows.map((r) => ({
    id: r.id,
    channel: r.channel as MessageChannel,
    status: r.status,
    suppressedReason: r.suppressed_reason,
    createdAt: r.created_at,
    automation: r.automation_name,
    // Masked here, so the response never carries a name or address in full (#550, UU PDP).
    customer: maskName(r.full_name),
    address: r.to_address ? (r.channel === "email" ? maskEmail(r.to_address) : maskStaffPhone(r.to_address)) : null,
  }));
}

export async function listCustomerMessages(db: CrmConn, merchantId: string, customerId: string, limit = 30) {
  const rows = await db
    .selectFrom("crm_messages as m")
    .innerJoin("crm_message_templates as t", "t.id", "m.template_id")
    .leftJoin("crm_campaigns as c", "c.id", "m.campaign_id")
    .leftJoin("crm_automations as a", "a.id", "m.automation_id")
    .select(["m.id", "m.channel", "m.status", "m.suppressed_reason", "m.body", "m.created_at", "m.sent_at", "t.name as template_name", "c.name as campaign_name", "a.name as automation_name"])
    // A promo skipped by the cap: the earlier promo that counted, as `hadRecentPromo` saw it (PM CRM on #511).
    .select(
      sql<Date | null>`CASE WHEN m.suppressed_reason = 'promo_cap' THEN (
        SELECT max(p.created_at) FROM crm_messages p
         WHERE p.merchant_id = m.merchant_id AND p.customer_id = m.customer_id AND p.purpose = 'marketing'
           AND p.status IN ('queued', 'sent', 'delivered', 'read') AND p.created_at < m.created_at
      ) END`.as("cap_by"),
    )
    .where("m.merchant_id", "=", merchantId)
    .where("m.customer_id", "=", customerId)
    .orderBy("m.created_at", "desc")
    .limit(limit)
    .execute();
  return rows.map((r) => ({
    id: r.id,
    channel: r.channel as MessageChannel,
    status: r.status,
    suppressedReason: r.suppressed_reason,
    capBy: r.cap_by ? new Date(r.cap_by) : null,
    body: r.body,
    createdAt: r.created_at,
    sentAt: r.sent_at,
    source: r.campaign_name ?? r.automation_name ?? r.template_name,
  }));
}

