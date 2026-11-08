// No `server-only` import (review of #769): CRM modules that tests load unmocked import this file. It is only called from server code; its OpenWA key never leaves `openWaConfig`.
import { sql, type Kysely, type RawBuilder } from "kysely";
import { normalizePhone } from "@/lib/contact";
import { openWaConfig, type OpenWaConfig } from "@/server/crm/providers/openwa";
import type { DB } from "@/server/db/types";

type Env = Record<string, string | undefined>;

/*
 * A WhatsApp channel is one sending number (ADR-091): a row in `whatsapp_channels` keyed by the OpenWA
 * session id. `merchant_id` NULL is the shared Servana number. The row keeps no secret; the OpenWA base
 * URL and API key stay in the environment and are read here and nowhere else in the inbound path.
 */

export type ChannelState = "pending" | "connected" | "disconnected" | "blocked";

export interface ChannelContext {
  channelId: string;
  sessionId: string;
  scope: { kind: "shared" } | { kind: "merchant"; merchantId: string };
  state: ChannelState;
  /** E.164; null until the session has been scanned. */
  phone: string | null;
  /** Base URL and API key from the environment, the session id from the row. */
  config: OpenWaConfig;
  /** Keys the anti-ban guards (ADR-071). */
  senderKey: string;
}

/**
 * The channel an OpenWA session id belongs to, or null when it is not one of ours (or OpenWA is not
 * configured). The Servana number is the session in `OPENWA_SESSION_ID`; its shared row is made the
 * first time it is asked for, because a migration cannot read the environment. A session that is not
 * in the table stays unknown: a message to it is not ours to read.
 */
export async function resolveChannel(db: Kysely<DB>, sessionId: string, env: Env): Promise<ChannelContext | null> {
  const base = openWaConfig(env);
  if (!base) return null;
  const find = () => db.selectFrom("whatsapp_channels").selectAll().where("session_id", "=", sessionId).executeTakeFirst();
  let row = await find();
  if (!row && sessionId === base.sessionId) {
    // A parallel first message makes the same row; the unique session id keeps it to one.
    await db.insertInto("whatsapp_channels").values({ session_id: sessionId, state: "connected" }).onConflict((oc) => oc.column("session_id").doNothing()).execute();
    row = await find();
  }
  if (!row) return null;
  // Nothing else writes the phone (#1158): the Servana session takes the deployment's sender number, which also arms the echo guard in the router.
  if (!row.phone && sessionId === base.sessionId && row.merchant_id === null) {
    const phone = normalizePhone(env.WHATSAPP_SENDER_NUMBER?.trim());
    if (phone) {
      await db.updateTable("whatsapp_channels").set({ phone }).where("id", "=", row.id).where("phone", "is", null).execute();
      row = { ...row, phone };
    }
  }
  return {
    channelId: row.id,
    sessionId: row.session_id,
    scope: row.merchant_id === null ? { kind: "shared" } : { kind: "merchant", merchantId: row.merchant_id },
    state: row.state as ChannelState,
    phone: row.phone,
    config: { ...base, sessionId: row.session_id },
    senderKey: row.session_id,
  };
}

/**
 * SQL for "the merchant's own number can send now" (ADR-091): a connected channel whose session has
 * not dropped. `merchantColumn` is the merchant id column of the query it goes into, such as
 * `m.merchant_id`. The promo turn, the expiry rule and the sender picker all ask this one question.
 */
export function ownNumberUp(merchantColumn: string, now: Date): RawBuilder<boolean> {
  // A merchant with a `merchant_wa_numbers` row sends on its own number only while that row is active (ORD2-08);
  // one without a row is judged by its channel alone, as before the table existed.
  return sql<boolean>`EXISTS (SELECT 1 FROM whatsapp_channels own_wc WHERE own_wc.merchant_id = ${sql.ref(merchantColumn)} AND own_wc.state = 'connected'
    AND NOT EXISTS (SELECT 1 FROM merchant_wa_numbers own_mwn WHERE own_mwn.merchant_id = own_wc.merchant_id AND own_mwn.status <> 'active')
    AND NOT EXISTS (SELECT 1 FROM crm_whatsapp_senders s WHERE s.sender_key = own_wc.session_id AND s.paused_reason = 'session_down' AND s.paused_until > ${now}))`;
}

/** The status of the merchant's own number, or null when it has no `merchant_wa_numbers` row (the picker then reads the channel alone). */
export async function numberStatusOf(db: Kysely<DB>, merchantId: string): Promise<string | null> {
  const row = await db.selectFrom("merchant_wa_numbers").select("status").where("merchant_id", "=", merchantId).executeTakeFirst();
  return row?.status ?? null;
}

/** The merchants' own numbers that can send now: the newest connected channel of each merchant, as `chooseSender` picks it. */
export async function upOwnChannels(db: Kysely<DB>, now: Date): Promise<{ id: string; merchantId: string; sessionId: string }[]> {
  const rows = await db
    .selectFrom("whatsapp_channels as wc")
    .select(["wc.id", "wc.merchant_id", "wc.session_id"])
    .distinctOn("wc.merchant_id")
    .where("wc.merchant_id", "is not", null)
    .where("wc.state", "=", "connected")
    .where(ownNumberUp("wc.merchant_id", now))
    .orderBy("wc.merchant_id")
    .orderBy("wc.created_at", "desc")
    .execute();
  return rows.map((r) => ({ id: r.id, merchantId: r.merchant_id!, sessionId: r.session_id }));
}

/** The shared number's row, if it has one: rows are made when the number is first used. */
export function sharedChannelRow(db: Kysely<DB>, sessionId: string) {
  return db.selectFrom("whatsapp_channels").select(["id", "state"]).where("merchant_id", "is", null).where("session_id", "=", sessionId).executeTakeFirst();
}
