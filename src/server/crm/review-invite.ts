import { sql } from "kysely";
import type { SenderNamesLookup } from "./contracts";
import { inTransaction, type CrmConn, type CrmTx } from "./db";
import { CrmError } from "./errors";
import { enqueueMessage, getTemplate, hadRecentPromo, hasProvenPhone, promoCapDays, type Template } from "./messaging";
import { senderModes } from "./providers";
import { senderNameFor } from "./sender-names";
import type { SuppressedReason } from "./suppressed-reasons";

/*
 * Ajakan ulasan Google Maps, langkah 1 (#406, ADR-094). Tidak ada Google API: setelah tamu menilai
 * pesanan, CRM mengantre satu pesan WhatsApp berisi link ulasan cabang. Pesan itu promo biasa di antrean
 * yang sudah ada: izin promo, batas 1 promo per 7 hari lintas kanal, jam 09.00-20.00 dan pengaman nomor
 * (ADR-071) berlaku tanpa kode baru, dan BERHENTI membatalkan yang masih antre. Tidak ada pintu keluar
 * WhatsApp baru di sini; yang dibuat hanya baris `crm_messages`.
 */

/** Dari nilai ini ke atas tamu dianggap puas: sama dengan HIGH_RATING di feedback.ts (dijaga tes). */
export const SATISFIED_FROM = 4;
/** Ajakan dikirim paling cepat 1 jam, paling lambat 24 jam setelah penilaian (spek 06, Bagian 1). */
export const REVIEW_INVITE_DELAY_MS = 3_600_000;
export const REVIEW_INVITE_WINDOW_MS = 24 * 3_600_000;
/** A held invite is looked at again after this long. */
export const REVIEW_INVITE_RETRY_MS = 15 * 60_000;
/** Satu ajakan per tamu per cabang per 90 hari. */
const REVIEW_INVITE_REPEAT_DAYS = 90;
const REVIEW_LINK_MAX = 500;

const REVIEW_AUDIENCES = ["satisfied", "all"] as const;
export type ReviewAudience = (typeof REVIEW_AUDIENCES)[number];
/** Bawaan untuk merchant yang belum memilih: nilai 4-5 saja (keputusan owner 5 Nov 2026, ADR-094, risiko kebijakan Google diketahui). Pilihan yang sudah tersimpan tidak diubah. */
export const DEFAULT_REVIEW_AUDIENCE: ReviewAudience = "satisfied";

export const REVIEW_LINK_ERROR = "Link ini bukan link ulasan Google. Salin dari Google Business Profile, bagian Minta ulasan.";
/** The form field name the card shows a link problem under (`CrmError.field`). */
export const REVIEW_LINK_FIELD = "reviewLink";
export const REVIEW_NEEDS_LINK_ERROR = "Isi link ulasan Google satu cabang dulu, baru saklar bisa dinyalakan.";
export const REVIEW_LINK_EMPTY_WHILE_ON_ERROR = "Link tidak boleh kosong saat ajakan menyala. Matikan saklar dulu.";

/** Teks ajakan. Tanpa hadiah, diskon, atau imbalan apa pun (aturan Google, spek 06); baris BERHENTI ditambah sistem saat kirim. */
export const REVIEW_INVITE_BODY = "Halo Kak {{nama}}, terima kasih sudah mampir ke {{cabang}}. Kalau berkenan, boleh bantu ulas kami di Google? {{link}}";
const REVIEW_INVITE_TEMPLATE_NAME = "Ajakan ulasan Google";
/** Kunci templat ajakan. Bukan gaya di katalog: tidak muncul di daftar isi pesan maupun editor teks. */
const REVIEW_INVITE_STYLE_KEY = "review.invite.santai";
/** Kata yang tidak boleh ada di teks ajakan (Q-ULS-04): ulasan tidak ditukar dengan apa pun. */
export const REVIEW_FORBIDDEN_WORDS = ["hadiah", "diskon", "gratis", "promo", "poin", "voucher", "cashback", "imbalan", "potongan", "bonus"] as const;

/** Alasan sebuah ajakan tidak dikirim yang diputuskan di sini; alasan dari antrean pesan memakai SuppressedReason. */
export const REVIEW_SKIP_REASONS = [
  "audience",
  "link_missing",
  "switched_off",
  "no_customer",
  "test_customer",
  "phone_unconfirmed",
  "recent_invite",
  "promo_cap",
  "no_sender",
] as const;
type ReviewSkipReason = (typeof REVIEW_SKIP_REASONS)[number];

// ---------------------------------------------------------------- Link

/**
 * Link ulasan Google yang boleh disimpan: https dan salah satu alamat resmi Google untuk meminta ulasan.
 * Parameter tambahan diterima. Selain itu ditolak dengan satu kalimat (Q-ULS-01).
 */
export function parseGoogleReviewUrl(raw: string): string {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new CrmError(REVIEW_LINK_ERROR, "invalid", REVIEW_LINK_FIELD);
  }
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  // Each form names a place: a bare host or /maps (a map, a route, a search) is not a review link.
  const isGoogle =
    (host === "g.page" && path.length > 1) ||
    (host === "maps.app.goo.gl" && path.length > 1) ||
    (host === "g.co" && path.startsWith("/kgs/") && path.length > 5) ||
    ((host === "www.google.com" || host === "google.com") && (path.startsWith("/maps/place/") || (path === "/maps" && url.searchParams.has("cid")))) ||
    (host === "search.google.com" && path.startsWith("/local/writereview") && url.searchParams.has("placeid"));
  if (url.protocol !== "https:" || url.username || url.password || url.port || !isGoogle || url.href.length > REVIEW_LINK_MAX) {
    throw new CrmError(REVIEW_LINK_ERROR, "invalid", REVIEW_LINK_FIELD);
  }
  return url.href;
}

// ---------------------------------------------------------------- Settings

export interface ReviewSettings {
  enabled: boolean;
  audience: ReviewAudience;
  /** Link ulasan per cabang (store id); cabang tanpa link tidak mengajak. */
  links: Record<string, string>;
  /** Nama cabang untuk kalimat galat: link yang ditolak disebut dengan nama cabangnya. */
  storeNames?: ReadonlyMap<string, string>;
}

export async function getReviewSettings(db: CrmConn, merchantId: string): Promise<ReviewSettings> {
  const [row, links] = await Promise.all([
    db.selectFrom("crm_review_settings").select(["is_enabled", "audience"]).where("merchant_id", "=", merchantId).executeTakeFirst(),
    db.selectFrom("crm_review_links").select(["store_id", "url"]).where("merchant_id", "=", merchantId).execute(),
  ]);
  return {
    enabled: row?.is_enabled ?? false,
    audience: REVIEW_AUDIENCES.find((a) => a === row?.audience) ?? DEFAULT_REVIEW_AUDIENCE,
    links: Object.fromEntries(links.map((link) => [link.store_id, link.url])),
  };
}

export interface ReviewSettingsInput {
  enabled: boolean;
  audience: string;
  /** Teks yang diketik owner per cabang; kosong menghapus link cabang itu. Hanya cabang di sini yang berubah. */
  links: Record<string, string>;
  /** Nama cabang untuk kalimat galat: link yang ditolak disebut dengan nama cabangnya. */
  storeNames?: ReadonlyMap<string, string>;
}

/**
 * Menyimpan kartu "Ulasan Google". Semuanya diperiksa dulu, lalu ditulis sekali: link yang salah
 * membuat tidak ada yang tersimpan, saklar tetap seperti sebelumnya (R-STU-20). Saklar hanya bisa
 * menyala bila ada paling sedikit satu link tersimpan. `storeIds` adalah cabang yang boleh disentuh.
 */
export async function saveReviewSettings(db: CrmConn, merchantId: string, input: ReviewSettingsInput, storeIds: ReadonlySet<string>, now = new Date()): Promise<void> {
  const audience = REVIEW_AUDIENCES.find((a) => a === input.audience);
  if (!audience) throw new CrmError("Pilih siapa yang diajak.");
  const changes = Object.entries(input.links).map(([storeId, raw]) => {
    if (!storeIds.has(storeId)) throw new CrmError("Cabang tidak ditemukan. Muat ulang halaman.");
    if (!raw.trim()) return { storeId, url: null };
    try {
      return { storeId, url: parseGoogleReviewUrl(raw) };
    } catch (error) {
      // Several links are saved together, so the sentence says whose link it refused (#878).
      const name = input.storeNames?.get(storeId);
      if (error instanceof CrmError && name) throw new CrmError(`Link cabang ${name}: ${error.message}`, error.code, error.field);
      throw error;
    }
  });
  await inTransaction(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:review-settings:${merchantId}`}, 0))`.execute(trx);
    const before = await getReviewSettings(trx, merchantId);
    const after = { ...before.links };
    for (const change of changes) {
      if (change.url) after[change.storeId] = change.url;
      else delete after[change.storeId];
    }
    if (input.enabled && Object.keys(after).length === 0) {
      throw new CrmError(before.enabled ? REVIEW_LINK_EMPTY_WHILE_ON_ERROR : REVIEW_NEEDS_LINK_ERROR, "invalid", REVIEW_LINK_FIELD);
    }
    for (const change of changes) {
      if (change.url) {
        await trx
          .insertInto("crm_review_links")
          .values({ merchant_id: merchantId, store_id: change.storeId, url: change.url, updated_at: now })
          .onConflict((oc) => oc.columns(["merchant_id", "store_id"]).doUpdateSet({ url: change.url!, updated_at: now }))
          .execute();
      } else {
        await trx.deleteFrom("crm_review_links").where("merchant_id", "=", merchantId).where("store_id", "=", change.storeId).execute();
      }
    }
    const values = { is_enabled: input.enabled, audience, updated_at: now };
    await trx
      .insertInto("crm_review_settings")
      .values({ merchant_id: merchantId, ...values })
      .onConflict((oc) => oc.column("merchant_id").doUpdateSet(values))
      .execute();
  });
}

// ---------------------------------------------------------------- Planning (when a guest rates)

export interface PlanInput {
  merchantId: string;
  storeId: string;
  orderId: string;
  rating: number;
  now: Date;
}

/**
 * Dipanggil sekali per penilaian yang tersimpan. Saklar mati: tidak ada baris sama sekali. Selain itu
 * satu baris per pesanan (kunci unik), jadi penilaian yang dikirim ulang tidak membuat ajakan kedua.
 * Yang lolos menunggu jam CRM (`runDueReviewInvites`) 1 jam kemudian; yang tidak, ditulis lengkap
 * dengan alasannya supaya Penilaian tamu menjelaskannya.
 */
export async function planReviewInvite(db: CrmConn, input: PlanInput): Promise<"pending" | "skipped" | "off"> {
  const settings = await getReviewSettings(db, input.merchantId);
  if (!settings.enabled) return "off";
  const reason: ReviewSkipReason | null =
    settings.audience === "satisfied" && input.rating < SATISFIED_FROM ? "audience" : settings.links[input.storeId] ? null : "link_missing";
  await db
    .insertInto("crm_review_invites")
    .values({
      merchant_id: input.merchantId,
      store_id: input.storeId,
      order_id: input.orderId,
      rating: input.rating,
      state: reason ? "skipped" : "pending",
      reason,
      due_at: new Date(input.now.getTime() + REVIEW_INVITE_DELAY_MS),
      expires_at: new Date(input.now.getTime() + REVIEW_INVITE_WINDOW_MS),
      created_at: input.now,
      decided_at: reason ? input.now : null,
    })
    .onConflict((oc) => oc.columns(["merchant_id", "order_id"]).doNothing())
    .execute();
  return reason ? "skipped" : "pending";
}

// ---------------------------------------------------------------- Deciding (CRM clock)

/** Templat ajakan merchant ini, dibuat sekali. Teks yang sudah ada tidak ditimpa. */
async function inviteTemplate(trx: CrmTx, merchantId: string): Promise<Template> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:review-template:${merchantId}`}, 0))`.execute(trx);
  const found = await trx
    .selectFrom("crm_message_templates")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("channel", "=", "whatsapp")
    .where("style_key", "=", REVIEW_INVITE_STYLE_KEY)
    .executeTakeFirst();
  const id =
    found?.id ??
    (
      await trx
        .insertInto("crm_message_templates")
        .values({
          merchant_id: merchantId,
          name: REVIEW_INVITE_TEMPLATE_NAME,
          channel: "whatsapp",
          purpose: "marketing",
          subject: null,
          body: REVIEW_INVITE_BODY,
          style_key: REVIEW_INVITE_STYLE_KEY,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  return (await getTemplate(trx, merchantId, id))!;
}

type Decision = { to: "queued" | "pending" } | { to: "skipped"; reason: string };

/** Memutuskan satu ajakan yang sudah jatuh tempo. Semua aturan dinilai di sini, pada saat kirim, bukan saat dinilai. */
async function decide(trx: CrmTx, invite: { id: string; merchant_id: string; store_id: string; order_id: string; expires_at: Date }, now: Date, senderNames?: SenderNamesLookup): Promise<Decision> {
  const { merchant_id: merchantId } = invite;
  const settings = await getReviewSettings(trx, merchantId);
  if (!settings.enabled) return { to: "skipped", reason: "switched_off" satisfies ReviewSkipReason };
  const link = settings.links[invite.store_id];
  if (!link) return { to: "skipped", reason: "link_missing" satisfies ReviewSkipReason };

  const order = await trx.selectFrom("crm_orders").select("customer_id").where("merchant_id", "=", merchantId).where("source_order_id", "=", invite.order_id).executeTakeFirst();
  if (!order?.customer_id) return { to: "skipped", reason: "no_customer" satisfies ReviewSkipReason };
  const customerId = order.customer_id;
  // Satu tamu diputuskan satu per satu, supaya dua pesanannya tidak sama-sama lolos batas 90 hari dan 7 hari.
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:review-guest:${merchantId}:${customerId}`}, 0))`.execute(trx);

  const customer = await trx.selectFrom("crm_customers").select("is_test").where("merchant_id", "=", merchantId).where("id", "=", customerId).executeTakeFirst();
  if (!customer || customer.is_test) return { to: "skipped", reason: "test_customer" satisfies ReviewSkipReason };
  if (!(await hasProvenPhone(trx, merchantId, customerId))) return { to: "skipped", reason: "phone_unconfirmed" satisfies ReviewSkipReason };

  const repeat = await trx
    .selectFrom("crm_review_invites as i")
    .leftJoin("crm_messages as m", "m.id", "i.message_id")
    .select("i.id")
    .where("i.merchant_id", "=", merchantId)
    .where("i.store_id", "=", invite.store_id)
    .where("i.customer_id", "=", customerId)
    .where("i.id", "!=", invite.id)
    .where("i.created_at", ">", new Date(now.getTime() - REVIEW_INVITE_REPEAT_DAYS * 86_400_000))
    // Yang sudah terkirim atau masih antre menghitung; yang ditolak sebelum sampai ke tamu tidak.
    .where("i.state", "=", "queued")
    .where("m.status", "in", ["queued", "sent", "delivered", "read"])
    .executeTakeFirst();
  if (repeat) return { to: "skipped", reason: "recent_invite" satisfies ReviewSkipReason };

  // Tertahan sesuatu yang bisa selesai dalam jendela 24 jam (Q-ULS-09): tunggu putaran berikutnya,
  // lalu hangus sebagai "tidak dikirim". Tidak ada yang ditunda lebih lama dari jendelanya.
  const waits = (reason: ReviewSkipReason): Decision => (now >= invite.expires_at ? { to: "skipped", reason } : { to: "pending" });
  // WhatsApp belum tersambung: seperti pesan otomatis, tidak ada yang diantre sampai pengirimnya ada.
  if (senderModes().whatsapp === "off") return waits("no_sender");
  if (await hadRecentPromo(trx, merchantId, customerId, await promoCapDays(trx, merchantId), now)) return waits("promo_cap");

  const names = senderNames ? await senderNames(merchantId) : undefined;
  const dedupeKey = `review:${invite.order_id}`;
  const outcome = await enqueueMessage(trx, {
    merchantId,
    customerId,
    template: await inviteTemplate(trx, merchantId),
    dedupeKey,
    now,
    extraVars: { link },
    ...(names ? { sender: senderNameFor(names, invite.store_id) } : {}),
  });
  const message = await trx.selectFrom("crm_messages").select(["id", "status", "suppressed_reason"]).where("merchant_id", "=", merchantId).where("dedupe_key", "=", dedupeKey).executeTakeFirst();
  await trx.updateTable("crm_review_invites").set({ customer_id: customerId, message_id: message?.id ?? null }).where("id", "=", invite.id).execute();
  if (message?.status === "suppressed") return { to: "skipped", reason: message.suppressed_reason ?? "customer_inactive" };
  return { to: outcome === "queued" || outcome === "duplicate" ? "queued" : "pending" };
}

/**
 * Jam CRM: memutuskan ajakan yang sudah jatuh tempo, paling banyak `limit` per putaran. Tiap ajakan di
 * transaksinya sendiri dan dikunci barisnya, jadi dua putaran yang tumpang tindih tidak mengantre dua kali
 * (kunci pesan `review:<pesanan>` juga menahannya). Mengembalikan jumlah yang masuk antrean.
 */
export async function runDueReviewInvites(db: CrmConn, now: Date, senderNames?: SenderNamesLookup, limit = 100): Promise<number> {
  const due = await db.selectFrom("crm_review_invites").select("id").where("state", "=", "pending").where("due_at", "<=", now).orderBy("due_at").limit(limit).execute();
  let queued = 0;
  for (const { id } of due) {
    const state = await inTransaction(db, async (trx) => {
      const invite = await trx
        .selectFrom("crm_review_invites")
        .select(["id", "merchant_id", "store_id", "order_id", "expires_at"])
        .where("id", "=", id)
        .where("state", "=", "pending")
        .forUpdate()
        .skipLocked()
        .executeTakeFirst();
      if (!invite) return null;
      const decision = await decide(trx, invite, now, senderNames);
      if (decision.to === "pending") {
        // Held back: look again in a quarter of an hour, so a hundred held invites cannot keep newer ones from their turn.
        await trx.updateTable("crm_review_invites").set({ due_at: sql`least(${new Date(now.getTime() + REVIEW_INVITE_RETRY_MS)}::timestamptz, expires_at)` }).where("id", "=", id).execute();
        return "pending" as const;
      }
      await trx
        .updateTable("crm_review_invites")
        .set({ state: decision.to, reason: decision.to === "skipped" ? decision.reason : null, decided_at: now })
        .where("id", "=", id)
        .execute();
      return decision.to;
    });
    if (state === "queued") queued++;
  }
  return queued;
}

/**
 * Ajakan yang sudah diantre tetapi belum terkirim 24 jam setelah penilaian hangus: ia tidak dikirim
 * belakangan (spek 06). Yang sudah diambil pengirim tidak disentuh. Memakai alasan "Kedaluwarsa, tidak
 * dikirim" yang sama dengan promo yang kedaluwarsa.
 */
export async function expireStaleReviewInvites(db: CrmConn, now: Date): Promise<number> {
  // One transaction: the message and its invite row change together, so Studio never reads a queued invite for a message that is gone.
  return inTransaction(db, async (trx) => {
    const expired = await trx
      .updateTable("crm_messages")
      .set({ status: "suppressed", suppressed_reason: "promo_expired" satisfies SuppressedReason, error: null })
      .where("status", "=", "queued")
      .where("claimed_at", "is", null)
      .where("id", "in", trx.selectFrom("crm_review_invites").select("message_id").where("state", "=", "queued").where("expires_at", "<=", now).where("message_id", "is not", null))
      .returning("id")
      .execute();
    if (expired.length) {
      await trx
        .updateTable("crm_review_invites")
        .set({ state: "skipped", reason: "promo_expired", decided_at: now })
        .where("state", "=", "queued")
        .where("message_id", "in", expired.map((row) => row.id))
        .execute();
    }
    return expired.length;
  });
}

// ---------------------------------------------------------------- What Studio shows

type InviteStatus = "sent" | "waiting" | "skipped" | "expired";

export interface InviteView {
  status: InviteStatus;
  /** Kalimat pendek di bawah status, mis. "tamu belum setuju terima promo". */
  note: string;
  sentAt: Date | null;
}

const SKIP_NOTES: Record<string, string> = {
  audience: "tidak ada ajakan untuk nilai 1-3",
  link_missing: "link ulasan cabang belum diisi",
  not_messaged_first: "tamu belum pernah menulis ke WhatsApp kami",
  switched_off: "ajakan dimatikan sebelum waktunya",
  no_customer: "tamu tidak dikenali dari pesanan ini",
  test_customer: "pelanggan uji tidak diajak",
  phone_unconfirmed: "nomor belum dikonfirmasi tamu",
  recent_invite: "sudah diajak ulas dalam 90 hari",
  promo_cap: "sudah dapat promo minggu ini",
  no_sender: "WhatsApp belum tersambung",
  no_consent: "tamu belum setuju terima promo",
  no_address: "tidak ada nomor WhatsApp",
  customer_inactive: "pelanggan tidak aktif",
  customer_erased: "data tamu sudah dihapus",
  account_stopped: "tamu menghentikan pesan",
};

/** Satu baris Penilaian tamu: apa yang terjadi pada ajakannya. Null bila ajakan tidak menyala saat itu. */
export function inviteView(invite: { state: string; reason: string | null; message_status: string | null; message_reason: string | null; sent_at: Date | null }): InviteView {
  const note = (reason: string | null) => SKIP_NOTES[reason ?? ""] ?? "tidak dikirim";
  if (invite.state === "skipped" && invite.reason === "promo_expired") return { status: "expired", note: "tertahan lebih dari 24 jam, tidak dikirim", sentAt: null };
  if (invite.state === "skipped") return { status: "skipped", note: note(invite.reason), sentAt: null };
  if (invite.state === "pending") return { status: "waiting", note: "menunggu jam kirim", sentAt: null };
  switch (invite.message_status) {
    case "sent":
    case "delivered":
    case "read":
      return { status: "sent", note: "", sentAt: invite.sent_at };
    case "suppressed":
      return invite.message_reason === "promo_expired"
        ? { status: "expired", note: "tertahan lebih dari 24 jam, tidak dikirim", sentAt: null }
        : { status: "skipped", note: note(invite.message_reason), sentAt: null };
    case "failed":
      return { status: "skipped", note: "gagal terkirim", sentAt: null };
    default:
      return { status: "waiting", note: "menunggu jam kirim", sentAt: null };
  }
}

/** Ajakan untuk sekumpulan penilaian (id pesanan), dalam lingkup merchant. */
export async function invitesForOrders(db: CrmConn, merchantId: string, orderIds: readonly string[]): Promise<Map<string, InviteView>> {
  if (!orderIds.length) return new Map();
  const rows = await db
    .selectFrom("crm_review_invites as i")
    .leftJoin("crm_messages as m", "m.id", "i.message_id")
    .select(["i.order_id", "i.state", "i.reason", "m.status as message_status", "m.suppressed_reason as message_reason", "m.sent_at"])
    .where("i.merchant_id", "=", merchantId)
    .where("i.order_id", "in", [...orderIds])
    .execute();
  return new Map(rows.map((row) => [row.order_id, inviteView(row)]));
}

/** "Ajakan ulasan terkirim bulan ini": sejak awal bulan kalender WIB; pelanggan uji tidak pernah diajak. */
export async function invitesSentSince(db: CrmConn, merchantId: string, since: Date, storeIds: readonly string[] | null): Promise<number> {
  if (storeIds && storeIds.length === 0) return 0;
  const row = await db
    .selectFrom("crm_review_invites as i")
    .innerJoin("crm_messages as m", "m.id", "i.message_id")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("i.merchant_id", "=", merchantId)
    .where("m.status", "in", ["sent", "delivered", "read"])
    .where("m.sent_at", ">=", since)
    .$if(storeIds !== null, (q) => q.where("i.store_id", "in", [...storeIds!]))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}
