import { sql } from "kysely";
import type { SenderNames } from "./contracts";
import type { CrmTx } from "./db";
import { voidUnusedVouchers } from "./messaging";
import { senderNameForCustomer } from "./sender-names";

/** One merchant's customer whose WhatsApp promos a BERHENTI reply stopped. */
export interface StoppedPromo {
  merchantId: string;
  customerId: string;
}

/** Where a BERHENTI was written: a merchant's own number, or the shared Servana number (by its channel id). */
export type StopScope = { kind: "merchant"; merchantId: string } | { kind: "shared"; channelId: string };

/** How far back a promo sent over the shared number makes its merchant one a BERHENTI to that number stops (D14). */
export const SHARED_SENDER_DAYS = 30;

/**
 * The merchants a BERHENTI, STOP, STOP PROMO or STOP SEMUA to this number withdraws (ADR-091, D14). One
 * place decides it, so the router, the reply and the tests cannot disagree.
 *
 * - A merchant's own number: that merchant, when the phone is its customer.
 * - The shared number: the merchants that sent this phone a WhatsApp promo over the shared number in the
 *   last 30 days, plus those that still hold a promo for it, queued or held back. Not every merchant that
 *   holds a consent: a merchant that never wrote to this phone through Servana's number is not one the
 *   guest can have meant, and it keeps its consent until it does.
 * Only merchants where the phone is a customer count, since consent belongs to a customer. Sorted by id.
 */
export async function merchantsToStop(trx: CrmTx, scope: StopScope, phone: string, now: Date): Promise<string[]> {
  const customers = trx.selectFrom("crm_identities as i").select("i.merchant_id").where("i.kind", "=", "phone").where("i.value", "=", phone);
  if (scope.kind === "merchant") {
    const own = await customers.where("i.merchant_id", "=", scope.merchantId).executeTakeFirst();
    return own ? [scope.merchantId] : [];
  }
  const since = new Date(now.getTime() - SHARED_SENDER_DAYS * 86_400_000);
  const rows = await trx
    .selectFrom("crm_messages as m")
    .select("m.merchant_id")
    .distinct()
    .where("m.channel", "=", "whatsapp")
    .where("m.purpose", "=", "marketing")
    // This phone's promo: sent to this address, or to the customer who has this number. One test for the
    // "sent in 30 days" and the "still queued" halves, so they cannot drift apart.
    .where((eb) =>
      eb.or([
        eb("m.to_address", "=", phone),
        eb.exists(
          eb
            .selectFrom("crm_identities as pi")
            .select(sql`1`.as("one"))
            .whereRef("pi.merchant_id", "=", "m.merchant_id")
            .whereRef("pi.customer_id", "=", "m.customer_id")
            .where("pi.kind", "=", "phone")
            .where("pi.value", "=", phone),
        ),
      ]),
    )
    .where((eb) =>
      eb.or([
        // Sent over the shared number: rows before the channel column (NULL) went out over it too.
        eb.and([eb("m.status", "in", ["sent", "delivered", "read"]), eb("m.sent_at", ">", since), eb.or([eb("m.channel_id", "is", null), eb("m.channel_id", "=", scope.channelId)])]),
        eb("m.status", "=", "queued"),
      ]),
    )
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("crm_identities as i")
          .select(sql`1`.as("one"))
          .whereRef("i.merchant_id", "=", "m.merchant_id")
          .where("i.kind", "=", "phone")
          .where("i.value", "=", phone),
      ),
    )
    .orderBy("m.merchant_id")
    .execute();
  return rows.map((r) => r.merchant_id);
}

/** A promo still waiting for this guest that a BERHENTI cancelled; the router offers an automation's email after the commit. */
export interface CancelledPromo {
  id: string;
  merchantId: string;
  automationId: string | null;
}

export interface Withdrawn {
  /** The customers whose consent moved, or whose queued promos were cancelled. */
  stopped: StoppedPromo[];
  cancelled: CancelledPromo[];
}

/**
 * A guest replied BERHENTI, STOP or STOP PROMO (ADR-071): WhatsApp promo consent is withdrawn at the
 * merchants given (`merchantsToStop`), a row written even where none existed before, and the guest's
 * queued promos there are held as `no_consent` in the same transaction, their vouchers withdrawn with
 * them. Each write stays inside its own merchant. A consent already withdrawn is not written again, so a
 * repeated BERHENTI changes nothing and names nobody. A promo already claimed may be on its way and is
 * left to the dispatcher, as `closeWithdrawnWhatsAppPromos` does.
 */
export async function withdrawWhatsAppPromosByReply(trx: CrmTx, phone: string, now: Date, merchantIds: readonly string[]): Promise<Withdrawn> {
  if (merchantIds.length === 0) return { stopped: [], cancelled: [] };
  const customers = await trx
    .selectFrom("crm_identities as i")
    .select(["i.merchant_id", "i.customer_id"])
    .where("i.kind", "=", "phone")
    .where("i.value", "=", phone)
    .where("i.merchant_id", "in", merchantIds)
    .orderBy("i.merchant_id")
    .orderBy("i.customer_id")
    .execute();
  const stopped: StoppedPromo[] = [];
  const cancelled: CancelledPromo[] = [];
  for (const row of customers) {
    // The customer row is locked first, so a checkout recording consent at the same moment waits.
    await sql`SELECT id FROM crm_customers WHERE merchant_id = ${row.merchant_id} AND id = ${row.customer_id} FOR UPDATE`.execute(trx);
    const current = await trx
      .selectFrom("crm_current_consents")
      .select("granted")
      .where("merchant_id", "=", row.merchant_id)
      .where("customer_id", "=", row.customer_id)
      .where("channel", "=", "whatsapp")
      .where("purpose", "=", "marketing")
      .executeTakeFirst();
    let moved = false;
    if (!current || current.granted) {
      await trx
        .insertInto("crm_consents")
        .values({ merchant_id: row.merchant_id, customer_id: row.customer_id, channel: "whatsapp", purpose: "marketing", granted: false, source: "unsubscribe", recorded_at: now })
        .execute();
      moved = true;
    }
    const held = await trx
      .updateTable("crm_messages")
      .set({ status: "suppressed", suppressed_reason: "no_consent", error: null })
      .where("merchant_id", "=", row.merchant_id)
      .where("customer_id", "=", row.customer_id)
      .where("channel", "=", "whatsapp")
      .where("purpose", "=", "marketing")
      .where("status", "=", "queued")
      .where("claimed_at", "is", null)
      .returning(["id", "automation_id", "voucher_id"])
      .execute();
    if (held.length) {
      await voidUnusedVouchers(trx, row.merchant_id, held.flatMap((h) => (h.voucher_id ? [h.voucher_id] : [])));
      for (const h of held) cancelled.push({ id: h.id, merchantId: row.merchant_id, automationId: h.automation_id });
      moved = true;
    }
    if (moved) stopped.push({ merchantId: row.merchant_id, customerId: row.customer_id });
  }
  return { stopped, cancelled };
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
export async function withdrawAllWhatsAppByReply(trx: CrmTx, phone: string, now: Date, merchantIds: readonly string[]): Promise<Withdrawn> {
  const withdrawn = await withdrawWhatsAppPromosByReply(trx, phone, now, merchantIds);
  if (merchantIds.length === 0) return withdrawn;
  const customers = await trx
    .selectFrom("crm_identities as i")
    .select(["i.merchant_id", "i.customer_id"])
    .where("i.kind", "=", "phone")
    .where("i.value", "=", phone)
    .where("i.merchant_id", "in", merchantIds)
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
  return withdrawn;
}
