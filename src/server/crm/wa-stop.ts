import { sql } from "kysely";
import type { SenderNames } from "./contracts";
import type { CrmTx } from "./db";
import { senderNameForCustomer } from "./sender-names";

/** One merchant's customer whose WhatsApp promos a BERHENTI reply stopped. */
export interface StoppedPromo {
  merchantId: string;
  customerId: string;
}

/**
 * A guest replied BERHENTI, STOP or STOP PROMO (ADR-071). One WhatsApp number sends for every
 * merchant, and the chat does not tell them apart, so promo consent by WhatsApp is withdrawn at every
 * merchant where this number has it: the phone is looked up across merchants on purpose, as ADR-065
 * does for AKTIFKAN RINGKASAN, and each write stays inside its own merchant. Queued promos are not
 * touched here; the dispatcher checks consent again before each one leaves and suppresses it.
 * Returns the customers whose consent moved; a number with none to withdraw changes nothing.
 * A reply to a merchant's own number (`onlyMerchantId`, ADR-091) withdraws that merchant only.
 */
export async function withdrawWhatsAppPromosByReply(trx: CrmTx, phone: string, now: Date, onlyMerchantId: string | null = null): Promise<StoppedPromo[]> {
  const granted = await trx
    .selectFrom("crm_identities as i")
    .innerJoin("crm_current_consents as c", (join) => join.onRef("c.customer_id", "=", "i.customer_id").onRef("c.merchant_id", "=", "i.merchant_id"))
    .select(["i.merchant_id", "i.customer_id"])
    .where("i.kind", "=", "phone")
    .where("i.value", "=", phone)
    .$if(onlyMerchantId !== null, (qb) => qb.where("i.merchant_id", "=", onlyMerchantId!))
    .where("c.channel", "=", "whatsapp")
    .where("c.purpose", "=", "marketing")
    .where("c.granted", "=", true)
    .orderBy("i.merchant_id")
    .orderBy("i.customer_id")
    .execute();
  const stopped: StoppedPromo[] = [];
  for (const row of granted) {
    // The customer row is locked first, so a checkout recording consent at the same moment waits.
    await sql`SELECT id FROM crm_customers WHERE merchant_id = ${row.merchant_id} AND id = ${row.customer_id} FOR UPDATE`.execute(trx);
    await trx
      .insertInto("crm_consents")
      .values({ merchant_id: row.merchant_id, customer_id: row.customer_id, channel: "whatsapp", purpose: "marketing", granted: false, source: "unsubscribe", recorded_at: now })
      .execute();
    stopped.push({ merchantId: row.merchant_id, customerId: row.customer_id });
  }
  return stopped;
}

/** {{cabang}} of each stopped merchant, alphabetical and without repeats, for the one reply. */
export async function stoppedSenderNames(
  trx: CrmTx,
  stopped: readonly StoppedPromo[],
  namesOf: (merchantId: string) => Promise<SenderNames>,
): Promise<string[]> {
  const names: string[] = [];
  for (const row of stopped) {
    const name = await senderNameForCustomer(trx, row.merchantId, row.customerId, await namesOf(row.merchantId));
    if (!names.includes(name)) names.push(name);
  }
  return names.sort((a, b) => a.localeCompare(b, "id"));
}

/**
 * STOP SEMUA (#625): promos as BERHENTI does, and the account messages (receipts, points, levels) of every
 * merchant where this number is a customer. Account messages are held at enqueue and again at dispatch
 * from a consent row with purpose 'account' and granted = false. A verification code is sent straight to
 * the guest and is never held. Returns the customers whose promo consent moved, as BERHENTI does.
 */
export async function withdrawAllWhatsAppByReply(trx: CrmTx, phone: string, now: Date, onlyMerchantId: string | null = null): Promise<StoppedPromo[]> {
  const stopped = await withdrawWhatsAppPromosByReply(trx, phone, now, onlyMerchantId);
  const customers = await trx
    .selectFrom("crm_identities as i")
    .select(["i.merchant_id", "i.customer_id"])
    .where("i.kind", "=", "phone")
    .where("i.value", "=", phone)
    .$if(onlyMerchantId !== null, (qb) => qb.where("i.merchant_id", "=", onlyMerchantId!))
    .orderBy("i.merchant_id")
    .orderBy("i.customer_id")
    .execute();
  for (const row of customers) {
    await sql`SELECT id FROM crm_customers WHERE merchant_id = ${row.merchant_id} AND id = ${row.customer_id} FOR UPDATE`.execute(trx);
    const current = await trx
      .selectFrom("crm_current_consents")
      .select("granted")
      .where("merchant_id", "=", row.merchant_id)
      .where("customer_id", "=", row.customer_id)
      .where("channel", "=", "whatsapp")
      .where("purpose", "=", "account")
      .executeTakeFirst();
    if (current && !current.granted) continue;
    await trx
      .insertInto("crm_consents")
      .values({ merchant_id: row.merchant_id, customer_id: row.customer_id, channel: "whatsapp", purpose: "account", granted: false, source: "unsubscribe", recorded_at: now })
      .execute();
  }
  return stopped;
}
