import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { chooseSender } from "@/server/whatsapp/choose-sender";
import { isOrderCommand, type Classified } from "@/server/whatsapp/inbound/keywords";
import { consumeRate } from "@/server/limits";
import { MAX_TEXT, STAFF_HOLD_MS, readMessage, voiceFor, type ConvoDeps } from "./conversation";
import { waText } from "./texts";
import { sweepIdleConversations } from "./idle";
import { OPEN, WA_DRAFT_TTL_MS, expireWaDrafts, findOpenWaOrder } from "./draft";

/*
 * The door and the work queue of the order conversation (ADR-090, part b). The router decides in one step whether
 * a message belongs to a conversation (`claimInbound`), stores it and answers the webhook; the work happens
 * after, in `runWaOrderQueue`: read each queued message in order per guest, write the answers, and send them a
 * few seconds later. A message is read once even if the work dies half way: the answers are keyed by the
 * message and their position, and the order by the draft's idempotency key (draft.ts).
 */

type Db = Kysely<DB>;

/** A guest's answers wait this long after their message, so the chat does not answer faster than a person (Q-ORD-10). */
const delayMs = (random: () => number) => 2000 + Math.trunc(random() * 3000);
/** A message or answer taken by a worker that died is taken again after this. */
const STALE_MS = 2 * 60_000;
const MAX_ATTEMPTS = 3;
/** The answer goes only to a guest who wrote in the last day: our own rule, not WhatsApp's (ADR-090, section 8). */
const REPLY_WINDOW_MS = 24 * 60 * 60_000;
/** Guest text is kept 90 days, as the raw events are. */
const BODY_KEPT_MS = 90 * 24 * 60 * 60_000;

export interface ClaimInput {
  channelId: string;
  /** The merchant whose own number this is; null on the shared one. */
  channelMerchantId: string | null;
  peer: string;
  text: string;
  cls: Classified;
  now: Date;
}

/**
 * Whether a message belongs to the order conversation, and if so stores it for the work queue. `PESAN` starts
 * one (when some merchant has the feature on); STAF is read for anyone who has a conversation; BENAR, GANTI,
 * TAMBAH and BATAL only while the guest has an open draft or an unpaid order (K5); other text only while a
 * question is open, a draft or an unpaid order stands, or staff have the conversation. YA is ours only while Kak Servi's
 * offer waits under an open draft (ROB-05g). Anything else is not ours and goes on to the CRM keywords. Nothing is answered here.
 */
export async function claimInbound(trx: Transaction<DB>, input: ClaimInput): Promise<{ merchantId: string | null; conversationId: string } | null> {
  const { channelId, peer, text, cls, now } = input;
  let conv = await trx.selectFrom("wa_order_conversations").selectAll().where("channel_id", "=", channelId).where("peer", "=", peer).forUpdate().executeTakeFirst();
  // Handed back to the agent when staff have been quiet for 12 hours (Q-ORD-04, a proposal).
  if (conv?.agent_state === "needs_staff" && now.getTime() - conv.last_inbound_at.getTime() > STAFF_HOLD_MS) {
    await trx.updateTable("wa_order_conversations").set({ agent_state: "active", needs_staff_reason: null, needs_staff_since: null, staff_notified_at: null, updated_at: now }).where("id", "=", conv.id).execute();
    conv = { ...conv, agent_state: "active", needs_staff_since: null };
  }
  const starts = /^\s*pesan\b/i.test(text);
  const staff = cls.kind === "keyword" && cls.id === "order_staff";
  const command = isOrderCommand(cls);
  let claimed = false;
  if (starts) {
    const on = await trx
      .selectFrom("wa_order_settings")
      .select("merchant_id")
      .where("enabled", "=", true)
      .$if(input.channelMerchantId !== null, (qb) => qb.where("merchant_id", "=", input.channelMerchantId!))
      .limit(1)
      .executeTakeFirst();
    claimed = on !== undefined;
  } else if (conv?.merchant_id && conv.store_id) {
    if (staff) claimed = true;
    else {
      const open = await trx
        .selectFrom("wa_order_drafts")
        .select("id")
        .where("merchant_id", "=", conv.merchant_id)
        .where("store_id", "=", conv.store_id)
        .where("peer", "=", peer)
        .where("status", "in", [...OPEN])
        .where("expires_at", ">", now)
        .executeTakeFirst();
      const unpaid = open ? null : await findOpenWaOrder(trx, conv.merchant_id, conv.store_id, peer, now);
      // A conversation that has begun (a question asked, or how the order is taken chosen) goes on for as long as a draft does.
      const asking = (conv.awaiting !== null || conv.pending_text !== null || conv.order_channel !== null) && now.getTime() - conv.last_inbound_at.getTime() < WA_DRAFT_TTL_MS;
      // A bare number is the answer to our own open question; otherwise it belongs to the CRM's open list.
      // YA is the CRM's consent word; it is ours only while Kak Servi's offer waits under an open draft's summary (ROB-05g).
      const yes = cls.kind === "keyword" && cls.id === "yes";
      claimed = yes
        ? Boolean(open && conv.pending_offer)
        : cls.kind === "number"
          ? asking && conv.awaiting !== null
          : command
            ? Boolean(open || unpaid)
            : Boolean(open || unpaid || asking || conv.agent_state === "needs_staff");
    }
  }
  if (!claimed) return null;

  const tooLong = text.length > MAX_TEXT;
  const row = await trx
    .insertInto("wa_order_conversations")
    .values({ channel_id: channelId, peer, last_inbound_at: now, last_guest_snippet: text.slice(0, 80), created_at: now, updated_at: now })
    .onConflict((oc) => oc.columns(["channel_id", "peer"]).doUpdateSet({ last_inbound_at: now, last_guest_snippet: text.slice(0, 80), updated_at: now }))
    .returning(["id", "merchant_id"])
    .executeTakeFirstOrThrow();
  await trx
    .insertInto("wa_order_messages")
    .values({ conversation_id: row.id, direction: "in", status: "queued", body: text.slice(0, MAX_TEXT), interpretation: tooLong ? JSON.stringify({ too_long: true }) : null, run_after: now, created_at: now })
    .execute();
  return { merchantId: row.merchant_id, conversationId: row.id };
}

export interface QueueReport {
  read: number;
  sent: number;
  failed: number;
  errors: string[];
}

export interface QueueOptions {
  /** Waits for each answer's time before sending (the webhook's `after`); the minute tick does not wait. */
  wait?: boolean;
  random?: () => number;
  /** Only this conversation's messages and answers (the webhook's own guest); absent, everything that is due (the minute tick). */
  conversationId?: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads what is queued, then sends what is due. Safe to run at the same time from the webhook and the tick. */
export async function runWaOrderQueue(db: Db, deps: ConvoDeps, now: Date = new Date(), options: QueueOptions = {}): Promise<QueueReport> {
  const report: QueueReport = { read: 0, sent: 0, failed: 0, errors: [] };
  const random = options.random ?? Math.random;
  await expireWaDrafts(db, now);
  if (options.conversationId === undefined) await sweepIdleConversations(db, deps.env, now);
  const stale = new Date(now.getTime() - STALE_MS);
  const conversations = await db
    .selectFrom("wa_order_messages")
    .select("conversation_id")
    .distinct()
    .where("direction", "=", "in")
    .where((eb) => eb.or([eb.and([eb("status", "=", "queued"), eb("run_after", "<=", now)]), eb.and([eb("status", "=", "processing"), eb("claimed_at", "<", stale)])]))
    .$if(options.conversationId !== undefined, (qb) => qb.where("conversation_id", "=", options.conversationId!))
    .limit(50)
    .execute();
  for (const { conversation_id } of conversations) await readConversation(db, deps, conversation_id, now, random, report);
  await sendDue(db, deps, options.wait ? new Date(now.getTime() + 6000) : now, report, options.wait === true, now, options.conversationId);
  return report;
}

async function readConversation(db: Db, deps: ConvoDeps, conversationId: string, now: Date, random: () => number, report: QueueReport): Promise<void> {
  const stale = new Date(now.getTime() - STALE_MS);
  // One guest's messages are read one at a time, in the order they came, also across workers. The transaction only holds the advisory lock:
  // the writes below go through `db` on purpose, so each message's state survives a crash on its own (answers are idempotent by (reply_to, seq)).
  await db.transaction().execute(async (lock) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`wa-order:${conversationId}`}, 0))`.execute(lock);
    const jobs = await lock
      .selectFrom("wa_order_messages")
      .select(["id", "body", "interpretation", "attempts"])
      .where("conversation_id", "=", conversationId)
      .where("direction", "=", "in")
      .where((eb) => eb.or([eb.and([eb("status", "=", "queued"), eb("run_after", "<=", now)]), eb.and([eb("status", "=", "processing"), eb("claimed_at", "<", stale)])]))
      .orderBy("created_at")
      .orderBy("id")
      .execute();
    for (const job of jobs) {
      await db.updateTable("wa_order_messages").set({ status: "processing", claimed_at: now, attempts: job.attempts + 1 }).where("id", "=", job.id).execute();
      try {
        const tooLong = (job.interpretation as { too_long?: boolean } | null)?.too_long === true;
        const { outs, interpretation } = await readMessage(db, deps, { id: job.id, conversationId, body: job.body ?? "", tooLong }, now);
        const at = new Date(now.getTime() + delayMs(random));
        for (const [seq, out] of outs.entries()) {
          await db
            .insertInto("wa_order_messages")
            .values({
              conversation_id: conversationId,
              direction: "out",
              status: "queued",
              body: out.text,
              template_key: out.key,
              reply_to: job.id,
              seq,
              // A picture is told apart by its address kept beside the caption (no text of the guest is in it).
              interpretation: out.image ? JSON.stringify({ image: out.image }) : null,
              run_after: at,
              created_at: now,
            })
            .onConflict((oc) => oc.columns(["reply_to", "seq"]).doNothing())
            .execute();
        }
        // The text of the guest stays as it was stored; what was made of it is kept beside it, without the text.
        await db.updateTable("wa_order_messages").set({ status: "done", interpretation: JSON.stringify(interpretation), processed_at: now, error: null }).where("id", "=", job.id).execute();
        report.read++;
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 200) : "failed";
        report.errors.push(message);
        const giveUp = job.attempts + 1 >= MAX_ATTEMPTS;
        await db
          .updateTable("wa_order_messages")
          .set({ status: giveUp ? "failed" : "queued", error: message, run_after: new Date(now.getTime() + (job.attempts + 1) * 30_000) })
          .where("id", "=", job.id)
          .execute();
        // The ones after it wait: they would be read out of order.
        return;
      }
    }
  });
}

async function sendDue(db: Db, deps: ConvoDeps, until: Date, report: QueueReport, wait: boolean, now: Date, conversationId?: string): Promise<void> {
  const stale = new Date(now.getTime() - STALE_MS);
  const due = await db
    .selectFrom("wa_order_messages")
    .select(["id", "run_after", "reply_to", "template_key"])
    .where("direction", "=", "out")
    .where((eb) => eb.or([eb.and([eb("status", "=", "queued"), eb("run_after", "<=", until)]), eb.and([eb("status", "=", "processing"), eb("claimed_at", "<", stale)])]))
    .$if(conversationId !== undefined, (qb) => qb.where("conversation_id", "=", conversationId!))
    .orderBy("run_after")
    // The pictures of one book go in their order.
    .orderBy("created_at")
    .orderBy("seq")
    // A bigger batch per tick, so one busy branch is less likely to push other merchants' answers to the next one (not a per-merchant share).
    .limit(200)
    .execute();
  // A book whose page failed waits as a whole, so the pages never arrive out of order.
  const held = new Set<string>();
  for (const item of due) {
    if (item.template_key === "menu_book" && item.reply_to && held.has(item.reply_to)) continue;
    if (wait) await sleep(Math.max(0, item.run_after.getTime() - Date.now()));
    const at = wait ? new Date() : now;
    const taken = await db
      .updateTable("wa_order_messages")
      .set((eb) => ({ status: "processing", claimed_at: at, attempts: eb("attempts", "+", 1) }))
      .where("id", "=", item.id)
      .where((eb) => eb.or([eb("status", "=", "queued"), eb.and([eb("status", "=", "processing"), eb("claimed_at", "<", stale)])]))
      .returning(["conversation_id", "body", "attempts", "interpretation", "reply_to"])
      .executeTakeFirst();
    if (!taken) continue;
    const conv = await db.selectFrom("wa_order_conversations").select(["peer", "channel_id", "merchant_id", "store_id", "last_inbound_at"]).where("id", "=", taken.conversation_id).executeTakeFirstOrThrow();
    const finish = (status: "sent" | "skipped" | "failed", error: string | null = null) =>
      db.updateTable("wa_order_messages").set({ status, body: null, error, processed_at: at }).where("id", "=", item.id).execute();
    if (at.getTime() - conv.last_inbound_at.getTime() > REPLY_WINDOW_MS) {
      await finish("skipped", "no message from the guest in 24 hours");
      continue;
    }
    // Order replies are transactional, so no guard paces them; the shared number's daily cap still holds
    // them, as it does a keyword reply (ADR-091), since one guest message can make several of these.
    if (!(await consumeRate(db, "wa_reply_day", conv.channel_id, undefined, at))) {
      await finish("skipped", "wa_reply_day cap reached");
      continue;
    }
    const image = (taken.interpretation as { image?: unknown } | null)?.image;
    const imageUrl = typeof image === "string" ? image : null;
    const retry = async (error: string) => {
      const book = imageUrl && taken.reply_to ? taken.reply_to : null;
      if (book) held.add(book);
      if (taken.attempts >= MAX_ATTEMPTS) {
        report.failed++;
        await finish("failed", error);
        // A picture that cannot be sent is not the end of the chat: the rest of the book is dropped and the guest gets the menu's link as text instead.
        if (book) await abandonMenuBook(db, deps, { conversationId: taken.conversation_id, merchantId: conv.merchant_id, storeId: conv.store_id, replyTo: book, at });
      } else {
        const again = new Date(at.getTime() + taken.attempts * 30_000);
        await db.updateTable("wa_order_messages").set({ status: "queued", error, run_after: again }).where("id", "=", item.id).execute();
        // The pages after it wait for the same time, so the order of the book holds.
        if (book) await db.updateTable("wa_order_messages").set({ run_after: again }).where("reply_to", "=", book).where("template_key", "=", "menu_book").where("status", "=", "queued").execute();
      }
    };
    const chosen = await chooseSender(db, { merchantId: conv.merchant_id, purpose: "transactional", kind: "order_reply", now: at, replyTo: conv.channel_id }, { shared: { sender: deps.sender, guard: null }, env: deps.env, transport: deps.transport });
    if (!chosen.ok) {
      await retry(`no number: ${chosen.reason}`);
      continue;
    }
    try {
      // The answer's own id is the provider's key for a send that is tried again.
      await chosen.sender.send({ id: item.id, channel: "whatsapp", to: conv.peer, subject: null, body: taken.body ?? "", purpose: "transactional", providerTemplateName: null, ...(imageUrl ? { image: { url: imageUrl } } : {}) });
      await finish("sent");
      report.sent++;
      // A book's pictures leave a moment apart, as a person would send them.
      if (imageUrl) await sleep(deps.env.NODE_ENV === "test" ? 0 : IMAGE_GAP_MS);
    } catch (error) {
      await retry(error instanceof Error ? error.message.slice(0, 200) : "send failed");
    }
  }
}

/** The seq of the text that stands in for the pictures; clear of the answers' own positions and of the quiet session's. */
const MENU_TEXT_SEQ = 80;
const IMAGE_GAP_MS = 1200;

/** A page of the menu book failed for good: the pages after it are dropped, and the guest gets the link as text, once for the book. */
async function abandonMenuBook(db: Db, deps: ConvoDeps, args: { conversationId: string; merchantId: string | null; storeId: string | null; replyTo: string; at: Date }): Promise<void> {
  try {
    await db.updateTable("wa_order_messages").set({ status: "skipped", body: null, error: "an earlier page of the book failed", processed_at: args.at }).where("reply_to", "=", args.replyTo).where("template_key", "=", "menu_book").where("status", "=", "queued").execute();
    const sent = await db.selectFrom("wa_order_messages").select("id").where("reply_to", "=", args.replyTo).where("template_key", "=", "menu_book").where("status", "=", "sent").limit(1).executeTakeFirst();
    const key = sent ? "menusisa" : "menuteks";
    const voice = await voiceFor(db, deps.env, args.merchantId, args.storeId);
    await db
      .insertInto("wa_order_messages")
      .values({ conversation_id: args.conversationId, direction: "out", status: "queued", body: waText(key, voice.tone, voice.base), template_key: key, reply_to: args.replyTo, seq: MENU_TEXT_SEQ, run_after: args.at, created_at: args.at })
      .onConflict((oc) => oc.columns(["reply_to", "seq"]).doNothing())
      .execute();
  } catch {
    // The fallback is a courtesy; the picture's own failure is already on its row.
  }
}

/** Empties the guest's text and our answers' text once they are 90 days old (R-WA-09). What was made of them stays. */
export async function pruneWaOrderMessages(db: Db, now: Date): Promise<number> {
  const rows = await db
    .updateTable("wa_order_messages")
    .set({ body: null })
    .where("body", "is not", null)
    .where("status", "in", ["done", "sent", "skipped", "failed"])
    .where("created_at", "<", new Date(now.getTime() - BODY_KEPT_MS))
    .returning("id")
    .execute();
  // The conversation row keeps a snippet and held order text of its own; they go at the same age.
  await db
    .updateTable("wa_order_conversations")
    .set({ last_guest_snippet: null, pending_text: null })
    .where((eb) => eb.or([eb("last_guest_snippet", "is not", null), eb("pending_text", "is not", null)]))
    .where("last_inbound_at", "<", new Date(now.getTime() - BODY_KEPT_MS))
    .execute();
  return rows.length;
}
