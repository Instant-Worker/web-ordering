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
 */
export async function withdrawWhatsAppPromosByReply(trx: CrmTx, phone: string, now: Date): Promise<StoppedPromo[]> {
  const granted = await trx
    .selectFrom("crm_identities as i")
    .innerJoin("crm_current_consents as c", (join) => join.onRef("c.customer_id", "=", "i.customer_id").onRef("c.merchant_id", "=", "i.merchant_id"))
    .select(["i.merchant_id", "i.customer_id"])
    .where("i.kind", "=", "phone")
    .where("i.value", "=", phone)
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

/**
 * A guest replied STOP SEMUA (#625). Like `withdrawWhatsAppPromosByReply`, but also disables
 * account messages (receipts, points earned, summaries) on WhatsApp for this number at every
 * merchant where it has promo consent. OTP (verification codes) is never blocked — the check for
 * that is in the sender, not here.
 * Returns the customers whose promo consent was withdrawn and whose account messages were disabled.
 */
export async function withdrawWhatsAppAllByReply(trx: CrmTx, phone: string, now: Date): Promise<StoppedPromo[]> {
  const granted = await trx
    .selectFrom("crm_identities as i")
    .innerJoin("crm_current_consents as c", (join) => join.onRef("c.customer_id", "=", "i.customer_id").onRef("c.merchant_id", "=", "i.merchant_id"))
    .select(["i.merchant_id", "i.customer_id"])
    .where("i.kind", "=", "phone")
    .where("i.value", "=", phone)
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
    // Disable account messages (except OTP) for this customer at this merchant.
    await trx
      .updateTable("crm_customers")
      .set({ account_messages_off_at: now })
      .where("merchant_id", "=", row.merchant_id)
      .where("id", "=", row.customer_id)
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
