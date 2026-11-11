import "server-only";
import type { Kysely, Updateable } from "kysely";
import { loadSenderNames } from "@/server/crm-bridge";
import { senderNameFor } from "@/server/crm/sender-names";
import type { HttpTransport } from "@/server/crm/providers/http";
import type { MessageSender } from "@/server/crm/sender";
import { loadCatalog, type Catalog } from "@/server/counter/catalog";
import { getObjectStorage } from "@/server/storage/object-storage";
import { getMenuBookPages, refreshMenuBook } from "./menu-book-store";
import type { DB } from "@/server/db/types";
import { receiptBaseUrl } from "@/server/receipts/links";
import { chooseSender } from "@/server/whatsapp/choose-sender";
import { classify } from "@/server/whatsapp/inbound/keywords";
import { localClock } from "@/server/stores/hours";
import { storeOrderingState } from "@/server/stores/availability";
import { GUEST_MAX_QTY } from "@/lib/ordering/guest-order";
import { menuPhrases, mentionsAllergyWord, refusalOf, screenGuestText } from "@/server/robot/guard";
import { armForWa, offerForWa, recordOfferEvent } from "@/server/robot/offer-service";
import { verifiedCustomerOfPhone } from "@/server/robot/guest-history";
import { getRobotSettings } from "@/server/robot/settings";
import { answerToOffer, applyWaOffer, cartLinesOf, pendingOfferOf, readPendingOffer, type WaPendingOffer } from "@/server/robot/wa-offers";
import type { GuestItemInput } from "../place";
import {
  applyWaLines,
  cancelUnpaidWaOrder,
  confirmWaDraft,
  discardWaDraft,
  findOpenWaDraft,
  findOpenWaOrder,
  holdWaLines,
  orderLinesOf,
  seedWaLines,
  startWaDraft,
  updateWaDraft,
  type DraftQuote,
  type WaDraft,
  type WaDraftRefusal,
} from "./draft";
import { chargeAiReply, claimQuotaWarning, giveBackWarning, refundAiReply } from "./quota";
import type { GuestIntent, IntentDetail, Interpretation, Interpreter } from "@/server/robot/reading";
import { waText, type TextKey, type TextVars, type Tone } from "./texts";

/*
 * The conversation (ADR-090, part b): what happens when a guest's message is read, in a fixed order and without
 * a model deciding anything. The router stores the message and queues it (`queue.ts`); this reads it, changes the
 * draft or the order through the part-a functions, and writes the answers as text from the design board. The
 * guest's words reach the menu only through an `Interpreter`, whose lines the server then checks like a web cart.
 */

type Db = Kysely<DB>;
type Env = Record<string, string | undefined>;

/** A guest who asks for staff and hears nothing for this long is handed back to the agent (Q-ORD-04, a proposal). */
export const STAFF_HOLD_MS = 12 * 60 * 60_000;
/** The longest message the conversation reads (Q-ORD-08). */
export const MAX_TEXT = 500;
/** Unclear messages in a row before staff are told (PM ordering, 3 Nov). */
const UNCLEAR_LIMIT = 3;

export interface ConvoDeps {
  env: Env;
  interpreter: Interpreter | null;
  sender: MessageSender | null;
  transport?: HttpTransport;
}

export interface InboundJob {
  id: string;
  conversationId: string;
  body: string;
  tooLong: boolean;
}

export interface Out {
  key: TextKey | "server" | "menu_book";
  text: string;
  /** A picture sent with `text` as its caption: the public address of one page of the menu book (ROB-14). */
  image?: string;
}

interface Conv {
  id: string;
  channelId: string;
  peer: string;
  merchantId: string | null;
  storeId: string | null;
  awaiting: "channel" | "name" | "choice" | "add" | null;
  orderChannel: "takeaway" | "dine_in" | null;
  customerName: string | null;
  pendingText: string | null;
  agentState: "active" | "needs_staff";
  needsStaffSince: Date | null;
  staffNotifiedAt: Date | null;
  lastGuestSnippet: string | null;
  unclearStreak: number;
  /** The offer waiting under the last summary for a YA or a TIDAK (ROB-05g). */
  pendingOffer: WaPendingOffer | null;
}

async function loadConv(db: Db, id: string): Promise<Conv> {
  const row = await db.selectFrom("wa_order_conversations").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  return {
    id: row.id,
    channelId: row.channel_id,
    peer: row.peer,
    merchantId: row.merchant_id,
    storeId: row.store_id,
    awaiting: row.awaiting as Conv["awaiting"],
    orderChannel: row.order_channel as Conv["orderChannel"],
    customerName: row.customer_name,
    pendingText: row.pending_text,
    agentState: row.agent_state as Conv["agentState"],
    needsStaffSince: row.needs_staff_since,
    staffNotifiedAt: row.staff_notified_at,
    lastGuestSnippet: row.last_guest_snippet,
    unclearStreak: row.unclear_streak,
    pendingOffer: readPendingOffer(row.pending_offer),
  };
}

const patchConv = (db: Db, id: string, set: Updateable<DB["wa_order_conversations"]>, now: Date) => db.updateTable("wa_order_conversations").set({ ...set, updated_at: now }).where("id", "=", id).execute();

/** How a guest may say how the order is taken, in words that mean nothing else. */
export function parseChannel(text: string, asked = false): { channel: "takeaway" | "dine_in" | null; rest: string } {
  const take = /\b(ambil sendiri|ambil|take ?away|pick ?up|bawa pulang)\b[.,]?/i;
  // A bare "di sini" is ordinary Indonesian; it means dine-in only as the answer to the question of how the order is taken.
  const dine = asked ? /\b(makan di tempat|dine[- ]?in|makan sini|di sini)\b[.,]?/i : /\b(makan di tempat|dine[- ]?in|makan sini)\b[.,]?/i;
  if (dine.test(text)) return { channel: "dine_in", rest: text.replace(dine, " ").replace(/\s+/g, " ").trim() };
  if (take.test(text)) return { channel: "takeaway", rest: text.replace(take, " ").replace(/\s+/g, " ").trim() };
  return { channel: null, rest: text.trim() };
}

/** Whether the text asks about allergies or ingredients (see `mentionsAllergyWord`: the menu's own names are taken out first). */
export async function mentionsAllergy(db: Db, merchantId: string, storeId: string, text: string, getCatalog: () => Promise<Catalog> = () => loadCatalog(db, merchantId, storeId)): Promise<boolean> {
  if (!mentionsAllergyWord(text)) return false;
  // The caller's loader, so a message that needs the menu twice (here and for the reader) loads it once.
  return mentionsAllergyWord(text, menuPhrases(await getCatalog()));
}

/** A whole message that only cancels: "batal", "cancel aja", "gak jadi", "batalin pesanannya". Anything more ("cancel yang kopi") goes to the reader. */
export const CANCEL_SENTENCE = /^(?:tolong\s+)?(?:batal|cancel|batalin|batalkan|(?:gak|ga|nggak|tidak)\s+jadi)(?:\s+(?:aja|saja|deh|dong|ya|pesanan(?:nya)?|order(?:nya)?|semua(?:nya)?|please|pls))*[.!\s]*$/i;

/** The merchant's switch is off or the quota is used up; thrown out of the reader and answered by `readMessage`. */
class ReaderOff extends Error {}
/** The model call failed for a moment. */
class ReaderFailed extends Error {}

/** The people who get the merchant's daily summary, who are also told when the AI quota is nearly used. */
async function ownerSummaryPhones(db: Db, merchantId: string): Promise<string[]> {
  const rows = await db.selectFrom("owner_summary_recipients").select("phone").where("merchant_id", "=", merchantId).where("status", "=", "active").where("removed_at", "is", null).execute();
  return [...new Set(rows.map((row) => row.phone))];
}

interface Voice {
  tone: Tone;
  enabled: boolean;
  /** The merchant's own switch for the model reader. */
  aiEnabled: boolean;
  /** The merchant has Kak Servi on in WhatsApp (ROB-05g): the greeting names it and offers may follow a summary. */
  kakServi: boolean;
  base: TextVars;
  merchantName: string;
}

export async function voiceFor(db: Db, env: Env, merchantId: string | null, storeId: string | null): Promise<Voice> {
  if (!merchantId) return { tone: "santai", enabled: false, aiEnabled: false, kakServi: false, base: { branch: "" }, merchantName: "" };
  const [merchant, settings, store, names, robot] = await Promise.all([
    db.selectFrom("merchants").select(["name", "slug"]).where("id", "=", merchantId).executeTakeFirstOrThrow(),
    db.selectFrom("wa_order_settings").select(["enabled", "tone", "ai_enabled"]).where("merchant_id", "=", merchantId).executeTakeFirst(),
    storeId ? db.selectFrom("stores").select(["phone"]).where("merchant_id", "=", merchantId).where("id", "=", storeId).executeTakeFirst() : Promise.resolve(undefined),
    loadSenderNames(db, merchantId),
    getRobotSettings(db, merchantId),
  ]);
  const base = receiptBaseUrl(env);
  return {
    tone: (settings?.tone as Tone | undefined) ?? "santai",
    enabled: settings?.enabled === true,
    aiEnabled: settings?.ai_enabled !== false,
    kakServi: robot.waEnabled,
    merchantName: merchant.name,
    base: { branch: senderNameFor(names, storeId), menuUrl: base ? `${base}/order/${encodeURIComponent(merchant.slug)}` : undefined, phone: store?.phone ?? null, ...(robot.waEnabled ? { assistant: robot.displayName } : {}) },
  };
}

/** The first word of the name CRM has for this number at this merchant, if it has one. */
async function profileName(db: Db, merchantId: string, peer: string): Promise<string | null> {
  const row = await db
    .selectFrom("crm_identities as i")
    .innerJoin("crm_customers as c", (join) => join.onRef("c.merchant_id", "=", "i.merchant_id").onRef("c.id", "=", "i.customer_id"))
    .select("c.full_name")
    .where("i.kind", "=", "phone")
    .where("i.value", "=", peer)
    .where("i.merchant_id", "=", merchantId)
    .where("c.status", "=", "active")
    .executeTakeFirst();
  const first = row?.full_name?.trim().split(/\s+/)[0] ?? "";
  return first && first.length <= 40 ? first : null;
}

/** The store a guest's code names, on this number: `PREFIX-CODE` on the shared one, the code (or with its prefix) on a merchant's own. */
async function resolveCode(db: Db, channelId: string, token: string): Promise<{ merchantId: string; storeId: string } | { merchantId: string | null; storeId: null }> {
  const code = token.toUpperCase().replace(/[\s_]+/g, "-").replace(/[^A-Z0-9-]/g, "").replace(/^-+|-+$/g, "");
  const channel = await db.selectFrom("whatsapp_channels").select("merchant_id").where("id", "=", channelId).executeTakeFirst();
  const own = channel?.merchant_id ?? null;
  if (!code) return { merchantId: own, storeId: null };
  const [prefix, ...tail] = code.split("-");
  const byPrefix = await db.selectFrom("wa_order_settings").select("merchant_id").where("code_prefix", "=", prefix).executeTakeFirst();
  // A merchant's own number takes the code with or without its prefix; the shared one needs the prefix to know whose store it is.
  const merchantId = own ?? byPrefix?.merchant_id ?? null;
  const wanted = own && byPrefix?.merchant_id !== own ? code : tail.join("-");
  if (!merchantId || !wanted) return { merchantId, storeId: null };
  const store = await db
    .selectFrom("stores")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("code", "ilike", wanted)
    .where("is_active", "=", true)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return store ? { merchantId, storeId: store.id } : { merchantId, storeId: null };
}

/** When the branch opens later today (HH.MM on its own clock), if its hours say so. */
async function opensLaterToday(db: Db, storeId: string, now: Date): Promise<string | null> {
  const store = await db.selectFrom("stores").select("timezone").where("id", "=", storeId).executeTakeFirst();
  if (!store) return null;
  const clock = localClock(now, store.timezone);
  const rows = await db.selectFrom("store_hours").select(["day_of_week", "open_time"]).where("store_id", "=", storeId).where("channel", "is", null).execute();
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const later = rows
    .filter((row) => row.day_of_week === clock.day && minutes(row.open_time) > clock.minute)
    .map((row) => row.open_time.slice(0, 5))
    .sort()[0];
  return later ? later.replace(":", ".") : null;
}

/** A guest asking for the menu, in few words ("menu", "lihat menu dong") or saying they do not know what to order (ROB-14). */
const ASKS_FOR_MENU = new RegExp(
  [
    // A guest usually writes "Saya mau lihat menu", not "mau lihat menu": the subject in front is part of the ask.
    String.raw`^\s*(?:(?:saya|aku|gue|gw|sy)\s+)?(?:(?:tolong\s+)?(?:minta|kirim(?:kan)?|lihat|liat|(?:mau|pengen|pingin)\s+(?:lihat|liat)|boleh\s+(?:lihat|liat)|ada)\s+)?(?:buku\s+)?(?:daftar\s+)?menu(?:nya)?(?:\s+(?:dong|ya|kak|nya|apa\s+aja|apa\s+saja))*[\s.!?]*$`,
    String.raw`\b(?:bingung|belum\s+tahu|belum\s+tau|(?:ga|gak|nggak|ngga|tidak|enggak)\s+(?:tahu|tau))\b.{0,25}\b(?:pesan|pilih|mau\s+(?:pesan|makan|minum|beli|pilih))\b`,
    String.raw`\b(?:ada|punya)\s+menu\s+apa\b`,
  ].join("|"),
  "i",
);
export const asksForMenu = (text: string) => ASKS_FOR_MENU.test(text);
/** The book goes out on its own once in this time, at the start of a chat; a guest who asks for it gets it again after the shorter one. */
const MENU_BOOK_ONCE_MS = 12 * 60 * 60_000;
const MENU_BOOK_AGAIN_MS = 2 * 60_000;
/** A long book is cut here: WhatsApp's daily cap counts every picture. */
const MENU_BOOK_MAX_PAGES = 10;

/**
 * Reads one queued message and returns the answers to write. Everything it changes besides the answers goes
 * through the part-a functions or the conversation row. Throwing leaves the message queued to be read again.
 */
export async function readMessage(db: Db, deps: ConvoDeps, job: InboundJob, now: Date): Promise<{ outs: Out[]; interpretation: Record<string, unknown> }> {
  const outs: Out[] = [];
  const note: Record<string, unknown> = {};
  let conv = await loadConv(db, job.conversationId);
  let voice = await voiceFor(db, deps.env, conv.merchantId, conv.storeId);
  const say = (key: TextKey, extra: Partial<TextVars> = {}) => outs.push({ key, text: waText(key, voice.tone, { ...voice.base, name: conv.customerName, ...extra }) });
  const reload = async () => {
    conv = await loadConv(db, conv.id);
  };
  /** The pages of the menu book as pictures, or the menu's link as text when there is no book; each picture is one answer (ROB-14). */
  const sayMenuBook = async (reason: "greeting" | "asked"): Promise<string> => {
    const since = new Date(now.getTime() - (reason === "greeting" ? MENU_BOOK_ONCE_MS : MENU_BOOK_AGAIN_MS));
    const recent = await db.selectFrom("wa_order_messages").select("id").where("conversation_id", "=", conv.id).where("direction", "=", "out").where("template_key", "=", "menu_book").where("created_at", ">", since).limit(1).executeTakeFirst();
    // The book is checked against the menu now, so a price changed an hour ago is not sent as the old picture (owner, 11 Nov 2026).
    // A check that fails or finds nothing new leaves the book that is there; checkout always uses the live price anyway.
    const storage = getObjectStorage();
    if (!recent && conv.merchantId && conv.storeId && storage) await refreshMenuBook(db, storage, { merchantId: conv.merchantId, storeId: conv.storeId, now }).catch(() => undefined);
    const all = recent || !conv.merchantId || !conv.storeId ? [] : await getMenuBookPages(db, conv.merchantId, conv.storeId);
    if (all.length === 0) {
      // No book, or it went out a moment ago: only the link, never a word that something failed.
      if (reason === "asked") say("menulink");
      return recent ? "menu_book_repeat" : "menu_book_missing";
    }
    const pages = all.slice(0, MENU_BOOK_MAX_PAGES);
    for (const [index, page] of pages.entries()) {
      outs.push({ key: "menu_book", text: index === 0 ? waText("bukumenu", voice.tone, { ...voice.base, name: conv.customerName }) : `${index + 1}/${all.length}`, image: page.url });
    }
    // A long book is cut at the cap; the guest is told, with the link, that the rest is not here.
    if (all.length > pages.length) say("menusisa");
    return "menu_book";
  };
  const raw = job.body.trim();
  // `PESAN <kode>`: the only way into a conversation on the shared number (it names the branch). The first word is the code
  // (two words when "PESAN NOSTRO TBT" is how it was typed); what follows is the guest's first order text.
  const start = /^\s*pesan\b[\s:.-]*([\s\S]*)$/i.exec(raw);
  let target: Awaited<ReturnType<typeof resolveCode>> | null = null;
  let tail = "";
  if (start) {
    const words = start[1].trim().split(/\s+/).filter(Boolean);
    target = await resolveCode(db, conv.channelId, words[0] ?? "");
    tail = words.slice(1).join(" ");
    if (!target.storeId && words.length > 1) {
      const two = await resolveCode(db, conv.channelId, `${words[0]}-${words[1]}`);
      if (two.storeId) {
        target = two;
        tail = words.slice(2).join(" ");
      }
    }
  }
  const text = start ? tail : raw;
  const cls = classify(text);
  note.kind = cls.kind === "keyword" ? cls.id : "text";
  // An offer waits only for the very next message (ROB-05g): YA or TIDAK answers it, anything else (BENAR included) lets it lapse.
  const pending = conv.pendingOffer;
  const offerAnswer = pending ? answerToOffer(text) : null;
  if (pending && !offerAnswer) await patchConv(db, conv.id, { pending_offer: null }, now);

  if (start && target) {
    note.kind = "start";
    if (!target.storeId) {
      // The merchant is named only when the prefix told whose store was meant.
      const named = await voiceFor(db, deps.env, target.merchantId, null);
      outs.push({ key: "kodesalah", text: waText("kodesalah", named.tone, { ...named.base, branch: named.merchantName }) });
      note.result = "unknown_code";
      return { outs, interpretation: note };
    }
    await patchConv(db, conv.id, { merchant_id: target.merchantId, store_id: target.storeId, awaiting: null, order_channel: null, pending_text: null, unclear_streak: 0 }, now);
    await reload();
    voice = await voiceFor(db, deps.env, conv.merchantId, conv.storeId);
    // A merchant that has not turned this on gets no answer at all (the switch is silence, as for CRM's).
    if (!voice.enabled) {
      note.result = "switch_off";
      return { outs, interpretation: note };
    }
    if (conv.agentState === "needs_staff") return { outs, interpretation: { ...note, result: "needs_staff" } };
    const ordering = await storeOrderingState(db, conv.storeId!, now);
    if (!ordering.open || ordering.mode === "view_only") {
      say("tutup", { opensAt: await opensLaterToday(db, conv.storeId!, now) });
      note.result = "closed";
      return { outs, interpretation: note };
    }
    await patchConv(db, conv.id, { customer_name: conv.customerName ?? (await profileName(db, conv.merchantId!, conv.peer)) }, now);
    if (!tail) {
      await patchConv(db, conv.id, { awaiting: "channel" }, now);
      say("sapa");
      note.result = "greeted";
      note.menu_book = await sayMenuBook("greeting");
      return { outs, interpretation: note };
    }
    // The order came with the code: it is read now as the guest's first order text (how it is taken is asked if it was not said).
    await reload();
  }

  if (!conv.merchantId || !conv.storeId) {
    note.result = "no_store";
    return { outs, interpretation: note };
  }
  const merchantId = conv.merchantId;
  const storeId = conv.storeId;
  const staff = cls.kind === "keyword" && cls.id === "order_staff";

  // STAF is read at any time, also with the switch off (PM ordering, decision 8).
  if (!voice.enabled && !staff) {
    note.result = "switch_off";
    return { outs, interpretation: note };
  }

  const draft = await findOpenWaDraft(db, merchantId, storeId, conv.peer, now);
  const unpaidId = await findOpenWaOrder(db, merchantId, storeId, conv.peer, now);

  // The menu is loaded once per message, however many of the checks below need it.
  let catalogMemo: Promise<Catalog> | null = null;
  const catalogOnce = () => (catalogMemo ??= loadCatalog(db, merchantId, storeId));

  // The model reader is metered: one message is charged to the quota once, however many reads it takes, and a failed call gives it back.
  let charged = false;
  const ask = async (readerText: string): Promise<Interpretation> => {
    const reader = deps.interpreter!;
    if (reader.metered) {
      if (!voice.aiEnabled) throw new ReaderOff();
      if (!charged) {
        const result = await chargeAiReply(db, merchantId, storeId, job.id, now);
        if (result === "exhausted") throw new ReaderOff();
        charged = true;
        if (result === "charged") await warnIfDue();
      }
    }
    try {
      const reading = await reader(readerText, { catalog: await catalogOnce(), storeId });
      if (reading.usage) note.tokens = reading.usage;
      return reading;
    } catch (error) {
      // Only the model can "fail for a moment"; any other reader's error is the queue's to retry.
      if (!reader.metered) throw error;
      await refundAiReply(db, merchantId, storeId, job.id, now);
      throw new ReaderFailed(error instanceof Error ? error.message.slice(0, 200) : "failed");
    }
  };
  /** At 80 percent used, once: the people who get the daily summary hear it; if no one can be told, the notice stays open. */
  const warnIfDue = async () => {
    let warning;
    try {
      warning = await claimQuotaWarning(db, merchantId, now);
    } catch (error) {
      console.error("quota notice failed", error instanceof Error ? error.message : error);
      return;
    }
    if (!warning) return;
    // From here the notice is ours: if anything fails before someone is told, it is given back so a later message tries again.
    let any = false;
    try {
      const phones = await ownerSummaryPhones(db, merchantId);
      const chosen = phones.length ? await chooseSender(db, { merchantId, purpose: "transactional", kind: "staff_notice", now }, { shared: { sender: deps.sender, guard: null }, env: deps.env, transport: deps.transport }) : null;
      if (chosen?.ok) {
        const body = `Balasan otomatis Servana untuk ${voice.merchantName} bulan ini sudah terpakai ${Math.trunc((warning.used * 100) / warning.quota)}% (${warning.used} dari ${warning.quota}). Kalau kuota habis, tamu yang chat dikirimi tautan menu dan staf diberi tahu. Kuota kembali penuh tanggal 1.`;
        for (const phone of phones) {
          try {
            await chosen.sender.send({ id: `quota80:${merchantId}:${warning.periodStart}:${warning.resetSeq}:${phone}`, channel: "whatsapp", to: phone, subject: null, body, purpose: "transactional", providerTemplateName: null });
            any = true;
          } catch (error) {
            console.error("quota notice was not sent", error instanceof Error ? error.message : error);
          }
        }
      }
    } catch (error) {
      console.error("quota notice failed", error instanceof Error ? error.message : error);
    }
    if (!any) await giveBackWarning(db, merchantId, warning).catch((error) => console.error("quota notice was not reopened", error instanceof Error ? error.message : error));
  };

  const orderNoOf = async (orderId: string | null) => (orderId ? (await db.selectFrom("orders").select("order_no").where("id", "=", orderId).where("merchant_id", "=", merchantId).executeTakeFirst())?.order_no : undefined);

  const promptNext = async (): Promise<void> => {
    if (conv.awaiting === "channel") say("sapa");
    else if (conv.awaiting === "name") say("nama");
    else if (conv.awaiting === "add") say("tambah");
    // No draft and nothing asked, but an unpaid order stands: a later "terima kasih" gets the way to pay, not a request for a new order.
    else if (!draft && unpaidId) say("kasir", { orderNo: await orderNoOf(unpaidId) });
    else say("ganti");
  };

  /** Staff are told once; the guest hears who was told. */
  const askStaff = async (reason: "guest" | "unclear" | "ai_off", guestKey: TextKey | null, extra: Partial<TextVars> = {}) => {
    const told = await requestStaff(db, deps, conv, voice, reason, now);
    if (told === "no_contact") {
      say("stafkosong");
      return;
    }
    if (guestKey) say(guestKey, extra);
    await reload();
  };

  /**
   * The fixed answer to what is not an order. A `Record` over every intent, so a new intent that has no answer is a type error
   * and not a silent "next question" (review of #1016).
   */
  const INTENT_ANSWERS: Record<GuestIntent, (detail?: IntentDetail) => Promise<unknown>> = {
    ask_staff: () => askStaff("guest", "staf"),
    allergy_or_ingredient: async () => say("alergi"),
    price_or_rule_change: async (detail) => say(refusalOf("price_or_rule_change", detail) === "stay" ? "tetap" : "manipulasi"),
    off_topic: async () => say("luar"),
    other_language: async () => say("bahasalain"),
    greeting: () => promptNext(),
    sensitive_advice: async () => say("saranahli"),
    restricted_topic: async () => say("takikut"),
    private_or_internal: async (detail) => say(refusalOf("private_or_internal", detail) === "secret" ? "pii" : "rahasia"),
    abuse: async () => say("kasar"),
    complaint: () => askStaff("guest", "keluhan"),
    threat_or_emergency: async (detail) => {
      const kind = refusalOf("threat_or_emergency", detail);
      if (kind === "self_harm") say("darurat_diri");
      else if (kind === "threat") await askStaff("guest", "ancaman");
      else {
        say("darurat");
        await askStaff("guest", "staf");
      }
    },
  };
  const answerIntent = (intent: GuestIntent, detail?: IntentDetail) => INTENT_ANSWERS[intent](detail);

  if (staff) {
    await askStaff("guest", "staf");
    note.result = "staff";
    return { outs, interpretation: note };
  }
  // A guest who asked for staff is answered by staff; the agent is silent until it is handed back (K5).
  if (conv.agentState === "needs_staff" && cls.kind !== "keyword") {
    note.result = "needs_staff";
    return { outs, interpretation: note };
  }

  if (cls.kind !== "keyword" && asksForMenu(text)) {
    note.result = await sayMenuBook("asked");
    return { outs, interpretation: note };
  }
  if (pending && offerAnswer) {
    note.result = await answerOffer(pending, offerAnswer === "yes");
    return { outs, interpretation: note };
  }
  if (cls.kind === "keyword" && cls.id.startsWith("order_")) {
    note.result = await runCommand((cls as { id: string }).id);
    return { outs, interpretation: note };
  }
  try {
    note.result = await readText();
  } catch (error) {
    if (error instanceof ReaderOff) {
      // The merchant's switch is off or the quota is used up: free text goes to staff and the guest hears where else to order.
      await askStaff("ai_off", "kuota");
      note.result = "ai_off";
    } else if (error instanceof ReaderFailed) {
      // A moment's failure of the model: no staff notice, no charge; the guest is asked to send it again.
      say("modelgagal");
      note.result = "model_failed";
      note.error = error.message;
    } else throw error;
  }
  return { outs, interpretation: note };

  // -------------------------------------------------------------- commands (the matrix of the plan, section 1)

  async function runCommand(id: string): Promise<string> {
    const fresh = async () => {
      // How the new order is taken: what the guest chose, else how the unpaid one was.
      const taken = conv.orderChannel ?? (unpaidId ? (await db.selectFrom("orders").select("channel").where("id", "=", unpaidId).where("merchant_id", "=", merchantId).executeTakeFirst())?.channel : undefined);
      const orderChannel = taken === "dine_in" ? "dine_in" : "takeaway";
      await patchConv(db, conv.id, { order_channel: orderChannel }, now);
      return startWaDraft(db, { merchantId, storeId, channelId: conv.channelId, peer: conv.peer, orderChannel, customerName: conv.customerName }, now);
    };

    if (id === "order_confirm") {
      if (draft?.status === "awaiting_confirm") return confirm(draft);
      if (draft?.status === "awaiting_choice") {
        say("terbuka");
        return "choice_repeated";
      }
      if (draft) {
        await promptNext();
        return "incomplete";
      }
      // Only an unpaid order: the way to pay is said again; no second order is made.
      say("kasir", { orderNo: await orderNoOf(unpaidId) });
      return "payment_repeated";
    }
    if (id === "order_change") {
      if (draft?.status === "awaiting_choice") return summarise(await applyWaLines(db, draft, draft.lines, now));
      const target = draft ?? (await fresh());
      await seedWaLines(db, target, [], now);
      await patchConv(db, conv.id, { awaiting: null, pending_text: null }, now);
      say("ganti");
      return "reset";
    }
    if (id === "order_add") {
      if (draft?.status === "awaiting_choice") {
        const before = draft.replacesOrderId ? await orderLinesOf(db, merchantId, draft.replacesOrderId) : [];
        return summarise(await applyWaLines(db, draft, [...before, ...draft.lines], now));
      }
      if (!draft) {
        const target = await fresh();
        await seedWaLines(db, target, unpaidId ? await orderLinesOf(db, merchantId, unpaidId) : [], now);
      }
      await patchConv(db, conv.id, { awaiting: "add", pending_text: null }, now);
      say("tambah");
      return "add_asked";
    }
    // order_cancel
    const oldOrder = draft?.status === "awaiting_choice" || !draft ? (draft?.replacesOrderId ?? unpaidId) : null;
    if (draft) await discardWaDraft(db, draft, now);
    await patchConv(db, conv.id, { awaiting: null, pending_text: null, order_channel: null, unclear_streak: 0 }, now);
    if (oldOrder) {
      if (!(await cancelUnpaidWaOrder(db, merchantId, oldOrder, now))) {
        say("sudahdibayar", { orderNo: await orderNoOf(oldOrder) });
        return "cancel_refused";
      }
    }
    say("batal", { link: false });
    return "cancelled";
  }

  async function confirm(target: WaDraft): Promise<string> {
    // The order carries the guest's arm of the random split, so its value counts for the arm (ROB-05g).
    const arm = voice.kakServi ? await armForWa(db, { merchantId, peer: conv.peer, now }) : null;
    const result = await confirmWaDraft(db, { merchantId, draftId: target.id, version: target.version, robotArmAssignmentId: arm?.id, viaRobot: voice.kakServi }, now);
    if (result.ok) {
      say("kasir", { orderNo: result.order.orderNo });
      // The order is made: a later "terima kasih" is not a new order. The name stays for the next one.
      await patchConv(db, conv.id, { awaiting: null, pending_text: null, order_channel: null, unclear_streak: 0 }, now);
      return result.created ? "placed" : "placed_again";
    }
    if ("changes" in result) {
      say("hargaberubah", { changes: result.changes, total: result.quote.grandTotal });
      return "price_changed";
    }
    if (result.code === "previous_paid") {
      const was = target.replacesOrderId ? (await db.selectFrom("orders").select("order_no").where("id", "=", target.replacesOrderId).where("merchant_id", "=", merchantId).executeTakeFirst())?.order_no : undefined;
      say("sudahdibayar", { orderNo: was });
      return "previous_paid";
    }
    await refuse(result as WaDraftRefusal);
    return `refused_${result.code}`;
  }

  /** The summary of a draft that was just checked, or the reason it was not. */
  async function summarise(result: ({ ok: true; draft: WaDraft; quote: DraftQuote }) | WaDraftRefusal): Promise<string> {
    if (!result.ok) {
      await refuse(result);
      return `refused_${result.code}`;
    }
    // The guest is drawn into an arm of the split before any offer can be shown (ROB-05g); control then gets none.
    if (voice.kakServi) await armForWa(db, { merchantId, peer: conv.peer, now });
    say("ringkasan", {
      lines: result.quote.lines,
      total: result.quote.grandTotal,
      channel: result.draft.orderChannel,
    });
    await patchConv(db, conv.id, { awaiting: null, pending_text: null, unclear_streak: 0 }, now);
    return "summary";
  }

  /**
   * One offer under the summary just written, when Kak Servi is on in WhatsApp (ROB-05g). The same engine and hard rules as the web chat: one per turn, two per
   * conversation, none after a TIDAK, none for the control arm, text from a template, prices from the database. It is added to the summary's own message, so it can
   * neither arrive before the summary nor apart from it, and it costs no model call and no extra answer of the day.
   */
  async function offerUnder(target: WaDraft): Promise<void> {
    if (!voice.kakServi) return;
    const shown = await offerForWa(db, {
      merchantId,
      storeId,
      channel: target.orderChannel,
      sessionId: conv.peer,
      cartDishIds: target.lines.map((line) => line.dishId),
      cartLines: cartLinesOf(target.lines),
      lang: voice.tone === "english" ? "en" : "id",
      tone: voice.tone,
      // The number's history is read only if a code proved it at some time; a message to our number proves nothing (ADR-091).
      verifiedCustomer: () => verifiedCustomerOfPhone(db, merchantId, conv.peer),
      now,
    });
    const summary = outs.findLast((out) => out.key === "ringkasan");
    if (!shown || !summary) return;
    summary.text = `${summary.text}\n\n${shown.text}`;
    const waiting = pendingOfferOf(shown, target.version);
    if (waiting) await patchConv(db, conv.id, { pending_offer: JSON.stringify(waiting) }, now);
  }

  /**
   * YA or TIDAK to the offer under the last summary. It counts only for the draft version the guest read it under; the changed lines are checked and quoted
   * again like any others, and the new summary is what BENAR confirms. Nothing changes without the YA.
   */
  async function answerOffer(offer: WaPendingOffer, yes: boolean): Promise<string> {
    await patchConv(db, conv.id, { pending_offer: null }, now);
    const log = (event: "accepted" | "declined") => recordOfferEvent(db, { merchantId, storeId, sessionId: conv.peer, offerId: offer.offerId, event, via: "wa", now });
    if (draft?.status !== "awaiting_confirm" || draft.version !== offer.version) {
      if (draft?.status === "awaiting_confirm") say("tawarantolak");
      else await promptNext();
      return "offer_stale";
    }
    if (!yes) {
      await log("declined");
      say("tawarantolak");
      return "offer_declined";
    }
    const lines = applyWaOffer(draft.lines, offer);
    const applied = lines ? await applyWaLines(db, draft, lines, now) : null;
    if (!applied) {
      // The lines no longer hold what the offer was for: nothing changed, and the summary above still stands.
      say("tawarantolak");
      return "offer_unusable";
    }
    if (!applied.ok) {
      await refuse(applied);
      return `refused_${applied.code}`;
    }
    await log("accepted");
    const result = await summarise(applied);
    if (result === "summary") await offerUnder(applied.draft);
    return "offer_accepted";
  }

  /** Says why the server said no, in the board's words where there are some and the server's own otherwise. */
  async function refuse(refusal: WaDraftRefusal, mayAsk = false): Promise<void> {
    const details = refusal.details ?? {};
    if (refusal.code === "unavailable") {
      const dish = typeof details.dishId === "string" ? await db.selectFrom("dishes").select("name").where("merchant_id", "=", merchantId).where("id", "=", details.dishId).executeTakeFirst() : undefined;
      // "Stok tinggal 2" is a different thing to say than "habis": the server's own words stand for it.
      if (dish && (typeof details.onHand !== "number" || details.onHand === 0)) {
        say("habis", { unavailable: dish.name });
        return;
      }
    }
    if (refusal.code === "closed" || refusal.code === "paused") {
      say("tutup", { opensAt: await opensLaterToday(db, storeId, now) });
      return;
    }
    if (refusal.code === "invalid_choice" && typeof details.groupId === "string") {
      const group = await db.selectFrom("customization_groups").select(["name", "min_select", "max_select", "parent_dish_id"]).where("merchant_id", "=", merchantId).where("id", "=", details.groupId).executeTakeFirst();
      const selected = typeof details.selected === "number" ? details.selected : 0;
      if (group && selected > group.max_select) {
        say("maks", { group: group.name, max: group.max_select });
        return;
      }
      if (group && selected < group.min_select && mayAsk) {
        const dish = await db.selectFrom("dishes").select("name").where("merchant_id", "=", merchantId).where("id", "=", group.parent_dish_id).executeTakeFirst();
        const choices = await db
          .selectFrom("customization_options as o")
          .innerJoin("dishes as d", "d.id", "o.child_dish_id")
          .select("d.name")
          .where("o.merchant_id", "=", merchantId)
          .where("o.group_id", "=", details.groupId)
          .orderBy("o.sort_order")
          .execute();
        say("kustom", { dish: dish?.name ?? "", choices: choices.map((c) => c.name) });
        return;
      }
    }
    outs.push({ key: "server", text: refusal.message });
  }

  // -------------------------------------------------------------- free text

  async function readText(): Promise<string> {
    if (job.tooLong) {
      say("panjang");
      return "too_long";
    }
    // "cancel aja" is BATAL said in a sentence: the same cancel, with no reader in between (ADR-106).
    if (CANCEL_SENTENCE.test(text.trim())) return runCommand("order_cancel");
    // Before the model: an emergency, a threat, a secret the guest typed, an attack on the assistant's job, allergies and heavy abuse get a fixed text, cost no quota and reach no model (ADR-108).
    const guard = await screenGuestText(text, async () => menuPhrases(await catalogOnce()));
    if (guard) {
      note.reading = { guard: guard.intent, ...(guard.detail ? { detail: guard.detail } : {}) };
      await answerIntent(guard.intent, guard.detail);
      return guard.intent === "allergy_or_ingredient" ? "allergy" : `guard_${guard.intent}`;
    }

    // The question that was asked is answered first.
    const answeringChoice = conv.awaiting === "choice";
    let rest = text;
    if (conv.awaiting === "name") {
      const name = text.replace(/\s+/g, " ").trim();
      if (!name || name.length > 40 || /\d/.test(name)) {
        say("nama");
        return "name_again";
      }
      await patchConv(db, conv.id, { customer_name: name, awaiting: null }, now);
      await reload();
      rest = "";
    }
    const parsed = parseChannel(rest, conv.awaiting === "channel");
    if (parsed.channel) {
      await patchConv(db, conv.id, { order_channel: parsed.channel, ...(conv.awaiting === "channel" ? { awaiting: null } : {}) }, now);
      await reload();
      if (draft) await updateWaDraft(db, draft, { orderChannel: parsed.channel }, now);
    }
    const mode = conv.awaiting === "add" ? "add" : undefined;
    const body = [conv.pendingText, parsed.rest].filter(Boolean).join(" ").trim();
    if (!body) {
      await promptNext();
      return "asked_next";
    }
    // An unpaid order stands and nothing was asked: words that are no order (a thank-you) get the way to pay, not a new order's questions.
    // The reading is kept: when it is an order, the code below uses it instead of asking the reader again.
    let early: Awaited<ReturnType<NonNullable<typeof deps.interpreter>>> | null = null;
    if (!draft && unpaidId && !conv.awaiting && !conv.pendingText && deps.interpreter) {
      early = await ask(body);
      if (early.kind === "unclear") {
        note.reading = { unclear: true };
        say("kasir", { orderNo: await orderNoOf(unpaidId) });
        return "order_exists";
      }
    }
    if (!conv.orderChannel) {
      await patchConv(db, conv.id, { pending_text: body.slice(0, MAX_TEXT), awaiting: "channel" }, now);
      say("sapa");
      return "asked_channel";
    }
    if (!deps.interpreter) {
      await askStaff("ai_off", "kuota");
      return "ai_off";
    }

    let reasking = false;
    let reading = early ?? (await ask(body));
    // An order text held for a missing choice may have been replaced by a new order: read the new text alone.
    if (reading.kind === "unclear" && conv.pendingText) reading = await ask(parsed.rest);
    // The answer to the required-choice question could not be read: the held order stays and the question is asked again (until the unclear limit).
    let heldText = body;
    if (reading.kind === "unclear" && answeringChoice && conv.pendingText && conv.unclearStreak + 1 < UNCLEAR_LIMIT) {
      const held = await ask(conv.pendingText);
      if (held.kind === "order") {
        await patchConv(db, conv.id, { unclear_streak: conv.unclearStreak + 1 }, now);
        reading = held;
        heldText = conv.pendingText;
        reasking = true;
      }
    }
    if (reading.kind === "intent") {
      // What is not an order is answered from a fixed text; the model writes none of it.
      note.reading = { intent: reading.intent };
      await answerIntent(reading.intent, reading.detail);
      return `intent_${reading.intent}`;
    }
    if (reading.kind === "remove") {
      note.reading = { remove: reading.dishIds.length, ...(reading.unmatched?.length ? { unmatched: reading.unmatched.length } : {}) };
      return removeItems(reading);
    }
    note.reading = reading.kind === "order" ? { lines: reading.lines.length, mode: reading.mode, ...(reading.unmatched?.length ? { unmatched: reading.unmatched.length } : {}) } : { unclear: true };
    if (reading.kind === "unclear") {
      const streak = conv.unclearStreak + 1;
      // Lines already read stay as they are while the guest is asked about the rest: the next text adds to them.
      const keepAdding = Boolean(reading.unmatched?.length) && draft?.status === "awaiting_confirm";
      await patchConv(db, conv.id, { unclear_streak: streak, pending_text: null, awaiting: keepAdding ? "add" : null }, now);
      if (streak >= UNCLEAR_LIMIT) {
        await askStaff("unclear", "unclear3");
        return "unclear_staff";
      }
      if (reading.unmatched?.length) say("tidakdikenal", { names: reading.unmatched, partial: false });
      else if (draft?.status === "awaiting_confirm") say("perintahasing");
      else if (draft?.status === "awaiting_choice") say("terbuka");
      else await promptNext();
      return "unclear";
    }

    // More than a chat order takes: the limit is said and staff are told; the order is never cut down to it, and the draft stays as it was.
    if (reading.lines.some((line) => line.qty > GUEST_MAX_QTY)) {
      await patchConv(db, conv.id, { pending_text: null, awaiting: null, unclear_streak: 0 }, now);
      await askStaff("guest", "jumlahbesar", { max: GUEST_MAX_QTY });
      return "qty_over_limit";
    }

    // The name on the order: CRM's, else asked once, with the order text kept to finish it.
    if (!conv.customerName) {
      const known = await profileName(db, merchantId, conv.peer);
      if (known) {
        await patchConv(db, conv.id, { customer_name: known }, now);
        await reload();
      } else {
        await patchConv(db, conv.id, { pending_text: body.slice(0, MAX_TEXT), awaiting: "name" }, now);
        say("nama");
        return "asked_name";
      }
    }

    let target = draft ?? (await startWaDraft(db, { merchantId, storeId, channelId: conv.channelId, peer: conv.peer, orderChannel: conv.orderChannel, customerName: conv.customerName }, now));
    if (target.orderChannel !== conv.orderChannel || target.customerName !== conv.customerName) target = await updateWaDraft(db, target, { orderChannel: conv.orderChannel, customerName: conv.customerName ?? undefined }, now);
    // A new order written while an unpaid one stands: the guest chooses what happens to the old one.
    if (!draft && target.replacesOrderId) {
      const held = await holdWaLines(db, target, reading.lines, now);
      if (!held.ok) {
        await refuse(held);
        return `refused_${held.code}`;
      }
      await patchConv(db, conv.id, { pending_text: null, awaiting: null, unclear_streak: 0 }, now);
      say("terbuka");
      return "choice_asked";
    }
    const lines: GuestItemInput[] = (mode ?? reading.mode) === "add" || (target.status === "collecting" && target.lines.length > 0) ? [...target.lines, ...reading.lines] : reading.lines;
    if (target.status === "awaiting_choice") {
      const held = await holdWaLines(db, target, lines, now);
      if (!held.ok) {
        await refuse(held);
        return `refused_${held.code}`;
      }
      say("terbuka");
      return "choice_asked";
    }
    const applied = await applyWaLines(db, target, lines, now);
    if (!applied.ok) {
      // A missing required choice is asked once; the order text is held so the answer completes it.
      await refuse(applied, !answeringChoice || reasking);
      if (outs.some((o) => o.key === "kustom")) {
        await patchConv(db, conv.id, { pending_text: heldText.slice(0, MAX_TEXT), awaiting: "choice" }, now);
        await discardEmpty(target);
        return "choice_required";
      }
      await patchConv(db, conv.id, { pending_text: null, awaiting: null }, now);
      await discardEmpty(target);
      return `refused_${applied.code}`;
    }
    const result = await summarise(applied);
    // No offer while the guest is still asked about what could not be placed: one question at a time.
    if (result === "summary" && !reading.unmatched?.length) await offerUnder(applied.draft);
    if (reading.unmatched?.length) {
      // What could not be placed is asked about by name, under the summary; the lines wait, and the next text adds to them.
      say("tidakdikenal", { names: reading.unmatched, partial: true });
      await patchConv(db, conv.id, { awaiting: "add" }, now);
    }
    return result;
  }

  /**
   * "hapus es teh": the dish's whole line leaves the draft and the summary is said again, with its BENAR/GANTI/TAMBAH/STAF words.
   * Nothing is guessed: a dish that is not in the draft, or has several lines in it (different choices), is named and left as it is;
   * what the reader could not place is asked about. A draft emptied is dropped.
   */
  async function removeItems(reading: Extract<Interpretation, { kind: "remove" }>): Promise<string> {
    const catalog = await catalogOnce();
    const nameOf = (dishId: string) => catalog.dishes.get(dishId)?.name ?? dishId;
    const editable = draft && (draft.status === "collecting" || draft.status === "awaiting_confirm") && draft.lines.length > 0 ? draft : null;
    const missing: string[] = [];
    const several: string[] = [];
    const taken = new Set<string>();
    for (const dishId of reading.dishIds) {
      const count = editable ? editable.lines.filter((line) => line.dishId === dishId).length : 0;
      if (count === 0) missing.push(nameOf(dishId));
      else if (count > 1) several.push(nameOf(dishId));
      else taken.add(dishId);
    }
    let result = "remove_nothing";
    if (editable && taken.size > 0) {
      const rest = editable.lines.filter((line) => !taken.has(line.dishId));
      if (rest.length === 0) {
        await discardWaDraft(db, editable, now);
        await patchConv(db, conv.id, { awaiting: null, pending_text: null, unclear_streak: 0 }, now);
        say("hapuskosong");
        result = "remove_emptied";
      } else {
        result = await summarise(await applyWaLines(db, editable, rest, now));
        if (result !== "summary") return result;
      }
    }
    if (missing.length) say("hapustidakada", { names: missing });
    if (several.length) say("hapusbanyak", { names: several });
    if (reading.unmatched?.length) say("hapustidakjelas", { names: reading.unmatched });
    return result;
  }

  /** A draft made only to ask a question, with nothing in it, is not kept. */
  async function discardEmpty(target: WaDraft): Promise<void> {
    if (target.lines.length === 0 && !target.replacesOrderId) await discardWaDraft(db, target, now);
  }
}

/**
 * A guest asks for staff, or the conversation cannot go on. The conversation is handed to staff and they are
 * told once (the key is `staff_notified_at`): the branch's own numbers first, else the people who receive
 * the daily summary. No one to tell is said as `no_contact`, and nothing is handed over.
 */
async function requestStaff(db: Db, deps: ConvoDeps, conv: Conv, voice: Voice, reason: "guest" | "unclear" | "ai_off", now: Date): Promise<"told" | "no_contact"> {
  if (!conv.merchantId || !conv.storeId) return "no_contact";
  const own = await db.selectFrom("wa_staff_contacts").select("phone").where("merchant_id", "=", conv.merchantId).where("store_id", "=", conv.storeId).execute();
  const recipients = own.length
    ? own
    : await db.selectFrom("owner_summary_recipients").select("phone").where("merchant_id", "=", conv.merchantId).where("status", "=", "active").where("removed_at", "is", null).execute();
  const phones = [...new Set(recipients.map((r) => r.phone))];
  if (phones.length === 0) return "no_contact";
  await patchConv(db, conv.id, conv.agentState === "needs_staff" ? {} : { agent_state: "needs_staff", needs_staff_reason: reason, needs_staff_since: now }, now);
  // One notice per hand-over: the claim is the conditional update, and a failed send gives it back.
  const claimed = await db.updateTable("wa_order_conversations").set({ staff_notified_at: now }).where("id", "=", conv.id).where("staff_notified_at", "is", null).returning("needs_staff_since").executeTakeFirst();
  if (!claimed) return "told";
  const sent = await notifyStaff(db, deps, conv, voice, phones, claimed.needs_staff_since ?? now, now);
  if (!sent) {
    // Nobody could be told: give the claim back, and do not hold the chat for staff who do not know (the guest hears `stafkosong`).
    await patchConv(db, conv.id, conv.agentState === "needs_staff" ? { staff_notified_at: null } : { staff_notified_at: null, agent_state: "active", needs_staff_reason: null, needs_staff_since: null }, now);
    return "no_contact";
  }
  return "told";
}

async function notifyStaff(db: Db, deps: ConvoDeps, conv: Conv, voice: Voice, phones: string[], since: Date, now: Date): Promise<boolean> {
  const chosen = await chooseSender(db, { merchantId: conv.merchantId, purpose: "transactional", kind: "staff_notice", now }, { shared: { sender: deps.sender, guard: null }, env: deps.env, transport: deps.transport });
  if (!chosen.ok) return false;
  const snippet = conv.lastGuestSnippet ? `\nPesan terakhir: ${conv.lastGuestSnippet}` : "";
  const body = `Tamu minta dibantu staf di ${voice.base.branch}.\nNomor: ${conv.peer}${snippet}\nBalas lewat WhatsApp: https://wa.me/${conv.peer.replace(/^\+/, "")}`;
  let any = false;
  for (const phone of phones) {
    try {
      await chosen.sender.send({ id: `staff:${conv.id}:${since.getTime()}:${phone}`, channel: "whatsapp", to: phone, subject: null, body, purpose: "transactional", providerTemplateName: null });
      any = true;
    } catch (error) {
      console.error("staff notice was not sent", error instanceof Error ? error.message : error);
    }
  }
  return any;
}
