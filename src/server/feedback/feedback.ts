import "server-only";
import { sql, type Kysely } from "kysely";
import { normalizePhone } from "@/lib/contact";
import { maskStaffEmail, maskStaffPhone, normalizeEmail, type ContactView } from "@/server/crm/contact";
import { crmDb } from "@/server/crm/db";
import { planReviewInvite } from "@/server/crm/review-invite";
import type { StoreScope } from "@/server/crm/scope";
import type { DB } from "@/server/db/types";
import { csvLine } from "@/server/reports/csv";
import { captureServerError } from "@/server/telemetry/posthog";

/*
 * Guest feedback after an order (ADR-041). The guest's status link (the order id) is the only key,
 * as for the status page itself, so a submission is checked against the same merchant, order source
 * and state the status route checks. One rating per order; staff read it in Studio.
 */

export const FEEDBACK_COMMENT_MAX = 500;
const REVIEW_URL_MAX = 500;
/** From this rating up the guest is offered the merchant's public review link; below it, asked what went wrong. */
export const HIGH_RATING = 4;
const CONTACT_CHANNELS = ["whatsapp", "email"] as const;
export type FeedbackContactChannel = (typeof CONTACT_CHANNELS)[number];

export type FeedbackErrorCode = "invalid" | "not_found" | "disabled" | "not_completed" | "already_submitted";

export class FeedbackError extends Error {
  constructor(
    message: string,
    readonly code: FeedbackErrorCode,
    readonly field?: string,
  ) {
    super(message);
  }
}

export interface GuestFeedbackInput {
  rating: number;
  comment: string | null;
  contact: { channel: FeedbackContactChannel; value: string } | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** Characters as PostgreSQL's char_length counts them (code points), so an emoji is one, not two. */
const length = (text: string) => [...text].length;

/** Reads the guest's request body. Contact details count only with a low rating, and only when given. */
export function parseGuestFeedback(body: unknown): GuestFeedbackInput {
  if (!isRecord(body)) throw new FeedbackError("Data tidak valid.", "invalid");
  const rating = body.rating;
  if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new FeedbackError("Pilih nilai 1 sampai 5.", "invalid", "rating");
  }
  let comment: string | null = null;
  if (body.comment !== undefined && body.comment !== null) {
    if (typeof body.comment !== "string") throw new FeedbackError("Komentar tidak valid.", "invalid", "comment");
    comment = body.comment.replace(/\r\n?/g, "\n").trim() || null;
    if (comment && length(comment) > FEEDBACK_COMMENT_MAX) {
      throw new FeedbackError(`Komentar paling banyak ${FEEDBACK_COMMENT_MAX} karakter.`, "invalid", "comment");
    }
  }
  let contact: GuestFeedbackInput["contact"] = null;
  if (rating < HIGH_RATING && body.contact !== undefined && body.contact !== null) {
    const raw = body.contact;
    if (!isRecord(raw) || !CONTACT_CHANNELS.includes(raw.channel as FeedbackContactChannel) || typeof raw.value !== "string") {
      throw new FeedbackError("Kontak tidak valid.", "invalid", "contact");
    }
    const channel = raw.channel as FeedbackContactChannel;
    if (raw.value.trim()) {
      const value = channel === "whatsapp" ? normalizePhone(raw.value.slice(0, 40)) : normalizeEmail(raw.value);
      if (!value) throw new FeedbackError(channel === "whatsapp" ? "Nomor WhatsApp tidak valid." : "Email tidak valid.", "invalid", "contact");
      contact = { channel, value };
    }
  }
  return { rating, comment, contact };
}

/** The merchant's public review page (Google Maps and the like). Only https, so the guest never leaves for a plain-text page. */
export function parseReviewUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new FeedbackError("Tautan ulasan harus alamat lengkap yang diawali https://.", "invalid", "reviewUrl");
  }
  if (url.protocol !== "https:" || !url.hostname.includes(".") || url.username || url.password) {
    throw new FeedbackError("Tautan ulasan harus alamat lengkap yang diawali https://.", "invalid", "reviewUrl");
  }
  if (url.href.length > REVIEW_URL_MAX) throw new FeedbackError(`Tautan ulasan paling panjang ${REVIEW_URL_MAX} karakter.`, "invalid", "reviewUrl");
  return url.href;
}

// ---------------------------------------------------------------- Settings

export interface FeedbackSettings {
  enabled: boolean;
  reviewUrl: string | null;
}

export async function getFeedbackSettings(db: Kysely<DB>, merchantId: string): Promise<FeedbackSettings> {
  const row = await db
    .selectFrom("merchant_feedback_settings")
    .select(["is_enabled", "public_review_url"])
    .where("merchant_id", "=", merchantId)
    .executeTakeFirst();
  return { enabled: row?.is_enabled ?? true, reviewUrl: row?.public_review_url ?? null };
}

export async function saveFeedbackSettings(db: Kysely<DB>, merchantId: string, settings: FeedbackSettings, now: Date = new Date()): Promise<void> {
  const values = { is_enabled: settings.enabled, public_review_url: settings.reviewUrl, updated_at: now };
  await db
    .insertInto("merchant_feedback_settings")
    .values({ merchant_id: merchantId, ...values })
    .onConflict((oc) => oc.column("merchant_id").doUpdateSet(values))
    .execute();
}

// ---------------------------------------------------------------- Guest side

/** What the status page shows: the form, the thank-you, or nothing. */
export interface GuestFeedbackState {
  /** The form can be sent: feedback is on, the order is completed and has no rating yet. */
  canSubmit: boolean;
  submitted: boolean;
  rating: number | null;
  /** Only after a high rating, and only when the merchant set one. */
  reviewUrl: string | null;
}

/** The order behind a status link, exactly as the status route finds it: an active merchant's web or table order. */
async function findGuestOrder(db: Kysely<DB>, merchantSlug: string, orderId: string) {
  return db
    .selectFrom("orders as o")
    .innerJoin("merchants as m", "m.id", "o.merchant_id")
    .select(["o.id", "o.merchant_id", "o.store_id", "o.status"])
    .where("m.slug", "=", merchantSlug)
    .where("m.status", "=", "active")
    .where("m.deleted_at", "is", null)
    .where("o.id", "=", orderId)
    .where("o.source", "in", ["web", "qr_table", "whatsapp"])
    .executeTakeFirst();
}

function stateOf(settings: FeedbackSettings, status: string, rating: number | null): GuestFeedbackState {
  return {
    canSubmit: rating === null && settings.enabled && status === "completed",
    submitted: rating !== null,
    rating,
    // Switching feedback off also stops sending guests to the public review page, even for an order
    // rated while it was on.
    reviewUrl: settings.enabled && rating !== null && rating >= HIGH_RATING ? settings.reviewUrl : null,
  };
}

/** Null when the link names no order the guest could see. */
export async function guestFeedbackState(db: Kysely<DB>, merchantSlug: string, orderId: string): Promise<GuestFeedbackState | null> {
  const order = await findGuestOrder(db, merchantSlug, orderId);
  if (!order) return null;
  const [settings, row] = await Promise.all([
    getFeedbackSettings(db, order.merchant_id),
    db.selectFrom("order_feedback").select("rating").where("merchant_id", "=", order.merchant_id).where("order_id", "=", order.id).executeTakeFirst(),
  ]);
  return stateOf(settings, order.status, row?.rating ?? null);
}

/** Stores the guest's rating once. A second try, even at the same moment, is refused by the unique order id. */
export async function submitGuestFeedback(
  db: Kysely<DB>,
  merchantSlug: string,
  orderId: string,
  input: GuestFeedbackInput,
  now: Date = new Date(),
): Promise<GuestFeedbackState> {
  const order = await findGuestOrder(db, merchantSlug, orderId);
  if (!order) throw new FeedbackError("Pesanan tidak ditemukan.", "not_found");
  const settings = await getFeedbackSettings(db, order.merchant_id);
  if (!settings.enabled) throw new FeedbackError("Penilaian tidak dibuka untuk pesanan ini.", "disabled");
  if (order.status !== "completed") throw new FeedbackError("Penilaian bisa dikirim setelah pesanan selesai.", "not_completed");
  // The parser already drops a contact with a high rating; this keeps HIGH_RATING the one rule for
  // any caller, so the database check (rating <= 3) never surfaces as a raw constraint error.
  if (input.contact && input.rating >= HIGH_RATING) throw new FeedbackError("Kontak hanya untuk nilai rendah.", "invalid", "contact");
  const saved = await db
    .insertInto("order_feedback")
    .values({
      merchant_id: order.merchant_id,
      store_id: order.store_id,
      order_id: order.id,
      rating: input.rating,
      comment: input.comment,
      contact_channel: input.contact?.channel ?? null,
      contact_value: input.contact?.value ?? null,
      created_at: now,
    })
    .onConflict((oc) => oc.column("order_id").doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!saved) throw new FeedbackError("Penilaian untuk pesanan ini sudah terkirim.", "already_submitted");
  // The Google review invite (#406, ADR-094) is decided later by the CRM clock; a failure here never costs the guest their rating.
  try {
    await planReviewInvite(crmDb(db), { merchantId: order.merchant_id, storeId: order.store_id, orderId: order.id, rating: input.rating, now });
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { step: "review_invite_plan", merchant_id: order.merchant_id } });
  }
  return stateOf(settings, order.status, input.rating);
}

// ---------------------------------------------------------------- Studio side

export interface FeedbackFilter {
  storeId?: string | null;
  rating?: number | null;
  /** Ratings up to this one: 3 for Studio's "Perlu ditindak (nilai 1-3)" (#400). */
  maxRating?: number | null;
  /** Inclusive start. */
  from?: Date | null;
  /** Exclusive end. */
  to?: Date | null;
  /** "unsent": only ratings whose Google review invite is still waiting to go out (the chip "Ajakan belum terkirim", #878). */
  invite?: "unsent" | null;
}

/** The filter as the page's query string carries it, already checked: what the form shows back. */
export interface FeedbackQuery {
  store: string;
  rating: string;
  from: string;
  to: string;
  invite: string;
}

/** The `rating` query value for ratings below the review-link threshold, Studio's default view (#400). */
export const NEEDS_ACTION = "low";

/** The `invite` query value for ratings whose Google review invite has not gone out yet (#878). */
export const INVITE_UNSENT = "unsent";

/**
 * A link that opens a chat or an email to a guest who asked to be contacted: wa.me for WhatsApp
 * (an Indonesian 0 becomes 62), mailto for email. Null when the value cannot be one.
 */
export function contactLink(channel: string, value: string): string | null {
  if (channel === "whatsapp") {
    let digits = value.replace(/\D/g, "");
    if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
    return /^\d{8,15}$/.test(digits) ? `https://wa.me/${digits}` : null;
  }
  if (channel === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? `mailto:${value.trim()}` : null;
  return null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The start of a Jakarta calendar day; Indonesia's western time is UTC+7 all year. */
function wibDay(value: string | undefined): Date | null {
  if (!value || !DAY.test(value)) return null;
  const date = new Date(`${value}T00:00:00+07:00`);
  // Refuses days that do not exist, such as 2026-02-31.
  if (Number.isNaN(date.getTime()) || new Date(date.getTime() + 7 * 3_600_000).toISOString().slice(0, 10) !== value) return null;
  return date;
}

/**
 * Reads the Studio filter from a query string. A store outside `storeIds` (another merchant's, or
 * one a limited staff member does not manage), a rating outside 1–5 and a malformed date are dropped.
 * Dates are whole Jakarta days, both ends included.
 */
export function parseFeedbackQuery(query: Record<string, string | string[] | undefined>, storeIds: ReadonlySet<string>): { filter: FeedbackFilter; values: FeedbackQuery } {
  const one = (name: string) => {
    const value = query[name];
    return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  };
  const store = storeIds.has(one("store")) ? one("store") : "";
  const rating = /^[1-5]$/.test(one("rating")) || one("rating") === NEEDS_ACTION ? one("rating") : "";
  const from = wibDay(one("from"));
  const to = wibDay(one("to"));
  const invite = one("invite") === INVITE_UNSENT ? INVITE_UNSENT : "";
  return {
    filter: {
      storeId: store || null,
      rating: rating && rating !== NEEDS_ACTION ? Number(rating) : null,
      ...(rating === NEEDS_ACTION ? { maxRating: HIGH_RATING - 1 } : {}),
      from,
      to: to ? new Date(to.getTime() + 86_400_000) : null,
      invite: invite ? INVITE_UNSENT : null,
    },
    values: { store, rating, from: from ? one("from") : "", to: to ? one("to") : "", invite },
  };
}

function scoped(db: Kysely<DB>, merchantId: string, filter: FeedbackFilter, scope: StoreScope, withRating: boolean) {
  let query = db.selectFrom("order_feedback as f").where("f.merchant_id", "=", merchantId);
  // Staff limited to some stores read only those stores' feedback (ADR-019).
  if (scope) query = scope.length ? query.where("f.store_id", "in", [...scope]) : query.where(sql<boolean>`false`);
  if (filter.storeId) query = query.where("f.store_id", "=", filter.storeId);
  if (withRating && filter.rating) query = query.where("f.rating", "=", filter.rating);
  if (withRating && filter.maxRating) query = query.where("f.rating", "<=", filter.maxRating);
  if (filter.from) query = query.where("f.created_at", ">=", filter.from);
  if (filter.to) query = query.where("f.created_at", "<", filter.to);
  // Same meaning as the "Belum" status of `inviteView`: pending, or queued and not sent, failed or held back yet.
  if (filter.invite === INVITE_UNSENT) {
    query = query.where(
      (eb) =>
        sql<boolean>`exists (
          select 1 from crm_review_invites i left join crm_messages m on m.id = i.message_id
          where i.merchant_id = ${eb.ref("f.merchant_id")} and i.order_id = ${eb.ref("f.order_id")}
            and (i.state = 'pending' or (i.state = 'queued' and (m.id is null or m.status not in ('sent', 'delivered', 'read', 'suppressed', 'failed'))))
        )`,
    );
  }
  return query;
}

export interface FeedbackSummary {
  count: number;
  /** One decimal, null with no feedback. */
  average: number | null;
  /** Count per rating, 5 down to 1. */
  perRating: { rating: number; count: number }[];
}

/** The summary follows the store and date filter, not the rating filter, so the spread of ratings stays visible. */
export async function feedbackSummary(db: Kysely<DB>, merchantId: string, filter: FeedbackFilter, scope: StoreScope): Promise<FeedbackSummary> {
  const rows = await scoped(db, merchantId, filter, scope, false)
    .select(["f.rating", (eb) => eb.fn.countAll<string>().as("count")])
    .groupBy("f.rating")
    .execute();
  const counts = new Map(rows.map((row) => [row.rating, Number(row.count)]));
  const perRating = [5, 4, 3, 2, 1].map((rating) => ({ rating, count: counts.get(rating) ?? 0 }));
  const count = perRating.reduce((sum, row) => sum + row.count, 0);
  const total = perRating.reduce((sum, row) => sum + row.rating * row.count, 0);
  return { count, average: count ? Math.round((total * 10) / count) / 10 : null, perRating };
}

export interface FeedbackRow {
  id: string;
  createdAt: Date;
  rating: number;
  comment: string | null;
  contactChannel: string | null;
  contactValue: string | null;
  orderId: string;
  orderNo: string;
  /** The guest's name as the order carries it, null when none was given. */
  guestName: string | null;
  channel: string;
  storeId: string;
  storeName: string;
  /** True when `contactValue` is masked for this viewer (`feedbackContact`); it then has no link. */
  contactMasked: boolean;
}

/**
 * The contact a guest left in their feedback, as a viewer may see it (#550, PM decision on #544).
 * Staff who see customers' contacts in full see it in full. Staff who may only read CRM see it in full
 * only for feedback from a branch they manage (all of them when their role has no branch limit), since
 * the guest asked that branch to contact them; otherwise masked. This is the contact typed into the feedback, never the customer's own number, and
 * it unmasks nothing on the customer pages.
 */
export function feedbackContact(
  row: { storeId: string; contactChannel: string | null; contactValue: string | null },
  view: ContactView,
  scope: StoreScope,
): { value: string | null; masked: boolean } {
  if (!row.contactValue) return { value: row.contactValue, masked: false };
  // `scope === null` is every branch of the merchant: such a reader manages the branch of every row.
  if (view === "full" || scope === null || scope.includes(row.storeId)) return { value: row.contactValue, masked: false };
  const value = row.contactChannel === "email" ? maskStaffEmail(row.contactValue) : maskStaffPhone(row.contactValue);
  return { value, masked: true };
}

function rows(db: Kysely<DB>, merchantId: string, filter: FeedbackFilter, scope: StoreScope) {
  return scoped(db, merchantId, filter, scope, true)
    .innerJoin("orders as o", (join) => join.onRef("o.id", "=", "f.order_id").onRef("o.merchant_id", "=", "f.merchant_id"))
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "f.store_id").onRef("s.merchant_id", "=", "f.merchant_id"))
    .select([
      "f.id",
      "f.created_at",
      "f.rating",
      "f.comment",
      "f.contact_channel",
      "f.contact_value",
      "f.order_id",
      "o.order_no",
      "o.customer_name",
      "o.channel",
      "f.store_id",
      "s.name as store_name",
    ])
    .orderBy("f.created_at", "desc")
    .orderBy("f.id");
}

function toRow(row: Awaited<ReturnType<ReturnType<typeof rows>["execute"]>>[number], view: ContactView, scope: StoreScope): FeedbackRow {
  const contact = feedbackContact({ storeId: row.store_id, contactChannel: row.contact_channel, contactValue: row.contact_value }, view, scope);
  return {
    id: row.id,
    createdAt: new Date(row.created_at),
    rating: row.rating,
    comment: row.comment,
    contactChannel: row.contact_channel,
    contactValue: contact.value,
    contactMasked: contact.masked,
    orderId: row.order_id,
    orderNo: row.order_no,
    guestName: row.customer_name,
    channel: row.channel,
    storeId: row.store_id,
    storeName: row.store_name,
  };
}

export async function listFeedback(
  db: Kysely<DB>,
  merchantId: string,
  filter: FeedbackFilter,
  scope: StoreScope,
  page: { page: number; pageSize: number },
  /** "masked" for staff who may only read CRM: see `feedbackContact`. */
  contact: ContactView = "full",
): Promise<{ items: FeedbackRow[]; total: number }> {
  const [items, total] = await Promise.all([
    rows(db, merchantId, filter, scope)
      .limit(page.pageSize)
      .offset((page.page - 1) * page.pageSize)
      .execute(),
    scoped(db, merchantId, filter, scope, true)
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .executeTakeFirstOrThrow(),
  ]);
  return { items: items.map((row) => toRow(row, contact, scope)), total: Number(total.count) };
}

/** A spreadsheet holds this many rows comfortably; a longer range is narrowed by date. */
export const FEEDBACK_EXPORT_MAX = 10_000;

const CHANNEL_LABELS: Record<string, string> = { dine_in: "Makan di tempat", takeaway: "Bawa pulang", delivery: "Antar" };
const CONTACT_LABELS: Record<string, string> = { whatsapp: "WhatsApp", email: "Email" };

const wib = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

/** The export as CSV lines (header first), for `csvResponse`, which adds the byte order mark. */
export async function feedbackCsvLines(
  db: Kysely<DB>,
  merchantId: string,
  filter: FeedbackFilter,
  scope: StoreScope,
  contact: ContactView = "full",
): Promise<string[]> {
  const found = (await rows(db, merchantId, filter, scope).limit(FEEDBACK_EXPORT_MAX).execute()).map((row) => toRow(row, contact, scope));
  return [
    csvLine(["Waktu (WIB)", "Cabang", "No. pesanan", "Cara pesan", "Nilai", "Komentar", "Kontak lewat", "Kontak"]),
    ...found.map((row) =>
      csvLine([
        wib.format(row.createdAt),
        row.storeName,
        row.orderNo,
        CHANNEL_LABELS[row.channel] ?? row.channel,
        row.rating,
        row.comment,
        row.contactChannel ? (CONTACT_LABELS[row.contactChannel] ?? row.contactChannel) : null,
        row.contactValue,
      ]),
    ),
  ];
}
