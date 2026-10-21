import { formatIdr } from "@/lib/ordering/cart";
import type { OrderSnapshot } from "./contracts";
import type { CrmTx } from "./db";
import { enqueueMessage, type EnqueueOutcome } from "./messaging";
import { receiptStyleKey, ensureStyleTemplate, type AutomationStyle } from "./styles";

/**
 * Santai or Formal for the receipt: the voice of the merchant's first-order thank-you, the account
 * message closest to it. An active one wins over a switched-off one; Santai without either.
 */
async function receiptStyle(trx: CrmTx, merchantId: string): Promise<AutomationStyle> {
  const row = await trx
    .selectFrom("crm_automations as a")
    .innerJoin("crm_message_templates as t", (join) => join.onRef("t.id", "=", "a.template_id").onRef("t.merchant_id", "=", "a.merchant_id"))
    .select("t.style_key")
    .where("a.merchant_id", "=", merchantId)
    .where("a.trigger", "=", "first_order")
    .where("t.style_key", "is not", null)
    .orderBy("a.is_active", "desc")
    .orderBy("a.created_at", "desc")
    .executeTakeFirst();
  return row?.style_key?.endsWith(".formal") ? "formal" : "santai";
}

/**
 * Queues the WhatsApp receipts the ordering side found due (#402), in the same transaction that
 * applied the order. Transactional: no promo consent, no promo cap, no BERHENTI line. One per order
 * and number (the dedupe key), so a snapshot applied again queues nothing more.
 */
export async function queueReceipts(
  trx: CrmTx,
  input: { snapshot: OrderSnapshot; customerId: string; now: Date },
): Promise<EnqueueOutcome[]> {
  const { snapshot } = input;
  const due = snapshot.receipts ?? [];
  if (!due.length) return [];
  const template = await ensureStyleTemplate(trx, snapshot.merchantId, receiptStyleKey(await receiptStyle(trx, snapshot.merchantId)), "whatsapp");
  const outcomes: EnqueueOutcome[] = [];
  for (const receipt of due) {
    outcomes.push(
      await enqueueMessage(trx, {
        merchantId: snapshot.merchantId,
        customerId: input.customerId,
        template,
        dedupeKey: `receipt:${snapshot.orderId}:${receipt.phone}`,
        now: input.now,
        toAddress: receipt.phone,
        extraVars: { no_pesanan: snapshot.orderNo, total: formatIdr(snapshot.grandTotal), link: receipt.link },
        ...(snapshot.senderName ? { sender: snapshot.senderName } : {}),
      }),
    );
  }
  return outcomes;
}
