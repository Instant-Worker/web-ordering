// No `server-only` import (review of #769): CRM modules that tests load unmocked import this file. It is only called from server code; its OpenWA key never leaves `openWaConfig`.
import { sql, type Kysely } from "kysely";
import type { CrmConn } from "@/server/crm/db";
import type { HttpTransport } from "@/server/crm/providers/http";
import { senderModes } from "@/server/crm/providers";
import { OpenWaWhatsAppSender, openWaConfig, openWaSessionReady, type OpenWaConfig } from "@/server/crm/providers/openwa";
import type { MessageSender } from "@/server/crm/sender";
import { waGuardConfig } from "@/server/crm/wa-guard";
import type { WhatsAppGuard } from "@/server/crm/wa-sender-state";
import type { DB } from "@/server/db/types";
import { numberStatusOf, ownNumberUp, resolveChannel } from "./channels";

type Env = Record<string, string | undefined>;

/*
 * The one way out for WhatsApp (ADR-091, #745 part b). Every send asks here which number carries it:
 * the merchant's own when it is connected, otherwise the shared Servana number, for every kind of
 * message and promos too (owner, 3 Nov). Nothing else builds an OpenWA sender (tests/wa-single-exit).
 */

export type WaKind = "promo" | "review_invite" | "automation" | "receipt" | "otp" | "counter_code" | "summary" | "reservation" | "staff_notice" | "style_test" | "keyword_reply" | "order_reply";
export type SenderReason = "merchant_connected" | "merchant_disconnected" | "merchant_blocked" | "merchant_none" | "reply_channel" | "reply_channel_down";

export interface ChooseInput {
  /** NULL for a reply on the shared number that does not know its merchant yet. */
  merchantId: string | null;
  purpose: "marketing" | "transactional";
  kind: WaKind;
  now: Date;
  /** The channel an inbound message arrived on; only for `keyword_reply` and `order_reply`. */
  replyTo?: string;
}

/** The Servana number as the caller holds it: its sender and its anti-ban guard (null for the development fake). */
export interface SharedNumber {
  sender: MessageSender | null;
  guard: WhatsAppGuard | null;
}

export interface ChooseDeps {
  shared: SharedNumber;
  /** The environment the OpenWA config is read from: the caller passes its own, the picker reads no process-wide one. */
  env: Env;
  transport?: HttpTransport;
}

export type Chosen =
  | { ok: true; channelId: string | null; senderKey: string | null; sender: MessageSender; guard: WhatsAppGuard | null; via: "merchant" | "shared"; reason: SenderReason }
  // "paused": the number's automatic pause holds this promo where it is; it is not moved to the other number (owner, 3 Nov).
  | { ok: false; reason: "no_connected_channel" | "paused" };

type Q = Kysely<DB>;
interface ChannelRow {
  id: string;
  session_id: string;
  state: string;
}

/** The guards for a merchant's own number: the shared number's rules, keyed by the merchant's session. */
export function ownGuard(base: OpenWaConfig, sessionId: string, channelId: string, shared: WhatsAppGuard | null, env: Env, transport?: HttpTransport): WhatsAppGuard {
  return {
    config: shared?.config ?? waGuardConfig(env),
    senderKey: sessionId,
    channelId,
    timeZones: shared?.timeZones,
    random: shared?.random,
    sessionReady: () => openWaSessionReady({ ...base, sessionId }, transport),
  };
}

const paused = async (q: Q, senderKey: string, now: Date) => {
  const row = await q.selectFrom("crm_whatsapp_senders").select("paused_until").where("sender_key", "=", senderKey).executeTakeFirst();
  return Boolean(row?.paused_until && row.paused_until > now);
};

/**
 * One live number per merchant is a Studio rule, not a schema one (decided with the review of #769): if two
 * channel rows are ever connected, the newest carries the merchant's messages here and in `upOwnChannels`.
 */
/** Where a merchant's messages go before the shared number's own state is asked: its own number, or the reason it does not. */
async function ownRoute(q: Q, merchantId: string | null, now: Date, hasBase: boolean): Promise<{ row: ChannelRow | null; reason: SenderReason }> {
  if (!merchantId || !hasBase) return { row: null, reason: "merchant_none" };
  // The merchant's number status (ORD2-08) comes first: its own number is used only while it is active.
  const status = await numberStatusOf(q, merchantId);
  if (status && status !== "active") return { row: null, reason: status === "blocked" ? "merchant_blocked" : status === "disconnected" ? "merchant_disconnected" : "merchant_none" };
  const row = await q
    .selectFrom("whatsapp_channels")
    .select(["id", "session_id", "state"])
    .select(ownNumberUp("whatsapp_channels.merchant_id", now).as("up"))
    .where("merchant_id", "=", merchantId)
    // Not redundant with `up`: the query has no state filter, because a disconnected or blocked row is what
    // gives the reason ("terputus" label). A connected row must still win over a newer one that is not.
    .orderBy(sql`state = 'connected'`, "desc")
    .orderBy("created_at", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!row || row.state === "pending") return { row: null, reason: "merchant_none" };
  if (row.up) return { row, reason: "merchant_connected" };
  return { row: null, reason: row.state === "blocked" ? "merchant_blocked" : "merchant_disconnected" };
}

export async function chooseSender(db: Q | CrmConn, input: ChooseInput, deps: ChooseDeps): Promise<Chosen> {
  const q = db as unknown as Q;
  const { env } = deps;
  const base = openWaConfig(env);
  const { shared } = deps;
  const own = (row: ChannelRow, reason: SenderReason): Chosen => ({
    ok: true,
    channelId: row.id,
    senderKey: row.session_id,
    sender: new OpenWaWhatsAppSender({ ...base!, sessionId: row.session_id }, deps.transport),
    guard: ownGuard(base!, row.session_id, row.id, shared.guard, env, deps.transport),
    via: "merchant",
    reason,
  });
  const held = async (row: ChannelRow) => input.purpose === "marketing" && (await paused(q, row.session_id, input.now));

  // 1. An answer goes back on the number the guest wrote to, when that number is up.
  let reason: SenderReason | null = null;
  if ((input.kind === "keyword_reply" || input.kind === "order_reply") && input.replyTo && base) {
    const ch = await q
      .selectFrom("whatsapp_channels")
      .select(["id", "session_id", "state", "merchant_id"])
      .select(ownNumberUp("whatsapp_channels.merchant_id", input.now).as("up"))
      .where("id", "=", input.replyTo)
      .executeTakeFirst();
    // `up` also drops a number whose session was reported down, as every other path does.
    if (ch?.merchant_id && ch.state === "connected" && ch.up) return own(ch, "reply_channel");
    if (ch && !ch.merchant_id) reason = "reply_channel";
    else if (ch) reason = "reply_channel_down";
  }
  // 2 to 4. The merchant's own number when it is connected; otherwise the shared one, whatever the kind.
  if (!reason || reason === "reply_channel_down") {
    const route = await ownRoute(q, input.merchantId, input.now, base !== null);
    if (route.row) return (await held(route.row)) ? { ok: false, reason: "paused" } : own(route.row, route.reason);
    reason ??= route.reason;
  }
  // 5. The shared number, when it is connected too.
  const sender = shared.sender;
  if (!sender?.channels.includes("whatsapp")) return { ok: false, reason: "no_connected_channel" };
  const sessionId = shared.guard?.senderKey ?? base?.sessionId ?? null;
  const channel = sessionId ? await resolveChannel(q, sessionId, env) : null;
  if (channel && channel.state !== "connected") return { ok: false, reason: "no_connected_channel" };
  if (input.purpose === "marketing" && sessionId && (await paused(q, sessionId, input.now))) return { ok: false, reason: "paused" };
  return { ok: true, channelId: channel?.channelId ?? null, senderKey: sessionId, sender, guard: shared.guard, via: "shared", reason };
}

/** What Studio says about a merchant's numbers: which one carries its WhatsApp now, and whether it fell back to Servana's. */
export interface NumberView {
  via: "merchant" | "shared" | null;
  /** The merchant has a number that is disconnected or blocked, so Servana's carries its messages (label D13). */
  fellBack: boolean;
  /** The merchant's own session when it carries the messages: Studio reads that number's pause and limits. */
  senderKey?: string;
}

export async function numberView(db: Q | CrmConn, merchantId: string, now: Date, env: Env): Promise<NumberView> {
  const q = db as unknown as Q;
  const route = await ownRoute(q, merchantId, now, openWaConfig(env) !== null);
  if (route.row) return { via: "merchant", fellBack: false, senderKey: route.row.session_id };
  const session = openWaConfig(env)?.sessionId;
  const channel = session ? await resolveChannel(q, session, env) : null;
  const sharedUp = senderModes(env).whatsapp !== "off" && (!channel || channel.state === "connected");
  return { via: sharedUp ? "shared" : null, fellBack: sharedUp && (route.reason === "merchant_disconnected" || route.reason === "merchant_blocked") };
}
