import "server-only";
import type { Kysely } from "kysely";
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
export async function resolveChannel(db: Kysely<DB>, sessionId: string, env: Env = process.env): Promise<ChannelContext | null> {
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
