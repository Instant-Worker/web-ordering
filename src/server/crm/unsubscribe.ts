import { sql } from "kysely";
import { resolveCustomerId } from "./customers";
import { inTransaction, type CrmConn, type CrmTx } from "./db";
import { emailSuppressions } from "./email-suppression";
import type { MessageChannel } from "./sender";
import { readUnsubscribeToken } from "./unsubscribe-token";

type Env = Record<string, string | undefined>;

/*
 * Withdrawing promo consent from an email link, and taking it back (#535, UU PDP). Consent stays in
 * crm_consents (source 'unsubscribe'); crm_unsubscribe_log says how each request came, changed or not.
 * Undo only reverses an unsubscribe: a link cannot give consent to someone who never gave it.
 * Undo is also closed while one of the customer's email addresses is suppressed (a spam complaint or a
 * hard bounce): promos stay off there whatever consent says, so the page must not promise them.
 */

export type UnsubscribeAction = "withdraw" | "undo";
export type UnsubscribeVia = "one_click" | "page" | "complaint" | "poin_saya";

export interface UnsubscribeState {
  merchantId: string;
  customerId: string;
  channel: MessageChannel;
  /** Promo consent is current. */
  subscribed: boolean;
  /** The latest change was an unsubscribe and nothing blocks promos, so undo can bring them back. */
  canUndo: boolean;
  /** Email only: promos stay off because an address of this customer complained or bounced. */
  blocked: EmailBlock;
}

export type EmailBlock = "complaint" | "bounced" | null;

/** Whether a suppression stops promos to this customer by email; a bounce outranks a complaint. */
async function emailBlock(db: CrmConn, merchantId: string, customerId: string, channel: MessageChannel): Promise<EmailBlock> {
  if (channel !== "email") return null;
  const addresses = await db
    .selectFrom("crm_identities")
    .select("value")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("kind", "=", "email")
    .execute();
  let block: EmailBlock = null;
  for (const { value } of addresses) {
    const found = await emailSuppressions(db, merchantId, value);
    if (found.hardBounce) return "bounced";
    if (found.complaint) block = "complaint";
  }
  return block;
}

async function currentConsent(db: CrmConn, merchantId: string, customerId: string, channel: MessageChannel) {
  return db
    .selectFrom("crm_consents")
    .select(["granted", "source"])
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("channel", "=", channel)
    .where("purpose", "=", "marketing")
    .orderBy("recorded_at", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
}

function stateOf(
  merchantId: string,
  customerId: string,
  channel: MessageChannel,
  current: { granted: boolean; source: string } | undefined,
  blocked: EmailBlock,
): UnsubscribeState {
  return {
    merchantId,
    customerId,
    channel,
    subscribed: current?.granted === true,
    canUndo: blocked === null && current !== undefined && !current.granted && current.source === "unsubscribe",
    blocked,
  };
}

async function loadState(db: CrmConn, merchantId: string, customerId: string, channel: MessageChannel): Promise<UnsubscribeState> {
  const current = await currentConsent(db, merchantId, customerId, channel);
  return stateOf(merchantId, customerId, channel, current, await emailBlock(db, merchantId, customerId, channel));
}

/**
 * Applies one request inside the caller's transaction. The customer row is locked first, so two
 * one-click posts at once write one consent row. Returns whether consent moved.
 */
export async function applyConsentRequest(
  trx: CrmTx,
  input: { merchantId: string; customerId: string; channel: MessageChannel; action: UnsubscribeAction; via: UnsubscribeVia; now: Date },
): Promise<UnsubscribeState> {
  const { merchantId, customerId, channel, action, via, now } = input;
  await sql`SELECT id FROM crm_customers WHERE merchant_id = ${merchantId} AND id = ${customerId} FOR UPDATE`.execute(trx);
  const before = await loadState(trx, merchantId, customerId, channel);
  const change = action === "withdraw" ? before.subscribed : before.canUndo;
  if (change) {
    await trx
      .insertInto("crm_consents")
      .values({ merchant_id: merchantId, customer_id: customerId, channel, purpose: "marketing", granted: action === "undo", source: via === "poin_saya" ? "poin_saya" : "unsubscribe", recorded_at: now })
      .execute();
  }
  await trx.insertInto("crm_unsubscribe_log").values({ merchant_id: merchantId, customer_id: customerId, channel, action, via, changed: change, created_at: now }).execute();
  if (!change) return before;
  return action === "withdraw" ? { ...before, subscribed: false, canUndo: before.blocked === null } : { ...before, subscribed: true, canUndo: false };
}

/** Whose consent a token is for, followed through a merge; null for a bad token or an erased customer. */
async function scopeOf(db: CrmConn, token: string, env: Env) {
  const scope = readUnsubscribeToken(token, env);
  if (!scope) return null;
  const customerId = await resolveCustomerId(db, scope.merchantId, scope.customerId);
  return customerId ? { ...scope, customerId } : null;
}

export async function unsubscribeState(db: CrmConn, token: string, env: Env = process.env): Promise<UnsubscribeState | null> {
  const scope = await scopeOf(db, token, env);
  if (!scope) return null;
  return loadState(db, scope.merchantId, scope.customerId, scope.channel);
}

/** Withdraws or restores promo consent for a token. Repeating it changes nothing and answers the same. */
export async function changeConsentByToken(
  db: CrmConn,
  token: string,
  action: UnsubscribeAction,
  via: Extract<UnsubscribeVia, "one_click" | "page">,
  now: Date,
  env: Env = process.env,
): Promise<UnsubscribeState | null> {
  const scope = await scopeOf(db, token, env);
  if (!scope) return null;
  return inTransaction(db, (trx) => applyConsentRequest(trx, { ...scope, action, via, now }));
}
