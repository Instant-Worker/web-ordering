import { formatIdr } from "@/lib/ordering/cart";
import type { OrderSnapshot } from "./contracts";
import type { CrmTx } from "./db";
import { enqueueMessage, type EnqueueOutcome } from "./messaging";
import { receiptStyleKey, ensureStyleTemplate, findStyle, type AutomationStyle } from "./styles";
import { receiptTextError } from "@/lib/crm/style-text";
import { captureServerMessage } from "@/server/telemetry/posthog";
import { receiptDedupeKey, receiptStep } from "@/server/receipts/state";

/**
 * Santai or Formal for the receipt: the voice of the merchant's first-order thank-you, the account
 * message closest to it. An active one wins over a switched-off one; Santai without either.
 */
export async function receiptStyle(trx: CrmTx, merchantId: string): Promise<AutomationStyle> {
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
 * and number (the dedupe key), so a snapshot applied again queues nothing more; what an existing
 * message gets is `receiptStep`'s answer for the relay.
 */
export async function queueReceipts(
  trx: CrmTx,
  input: { snapshot: OrderSnapshot; customerId: string; now: Date },
): Promise<EnqueueOutcome[]> {
  const { snapshot } = input;
  const due = snapshot.receipts ?? [];
  if (!due.length) return [];
  const key = receiptStyleKey(await receiptStyle(trx, snapshot.merchantId));
  const saved = await ensureStyleTemplate(trx, snapshot.merchantId, key, "whatsapp");
  // Checked again at send time (PM ordering on #592, P-3): a text saved before the rule may carry a
  // voucher or a link. The default struk goes instead, and the row is left for the owner to fix.
  let template = saved;
  if (receiptTextError(saved.subject, saved.body)) {
    template = { ...saved, body: findStyle(key)!.body };
    warnOnce(saved.id, () =>
      captureServerMessage("A saved struk text carries a voucher or a link; the default struk was sent", {
        service: "crm",
        tags: { merchant_id: snapshot.merchantId, style_key: key, template_id: saved.id },
      }),
    );
  }
  const program = await trx.selectFrom("crm_programs").select(["wa_replies_on", "mode"]).where("merchant_id", "=", snapshot.merchantId).executeTakeFirst();
  const outcomes: EnqueueOutcome[] = [];
  for (const receipt of due) {
    const dedupeKey = receiptDedupeKey(snapshot.orderId, receipt.phone);
    const earlier = await trx.selectFrom("crm_messages").select("status").where("merchant_id", "=", snapshot.merchantId).where("dedupe_key", "=", dedupeKey).executeTakeFirst();
    // The relay never sends a struk twice nor revives one: only the cashier's tap does (receiptStep).
    if (receiptStep(earlier, "relay") !== "queue") {
      outcomes.push("duplicate");
      continue;
    }
    outcomes.push(
      await enqueueMessage(trx, {
        merchantId: snapshot.merchantId,
        customerId: input.customerId,
        template,
        dedupeKey,
        now: input.now,
        toAddress: receipt.phone,
        // A table bill's struk is for the whole bill: its label and total, not the carrier order's (#598).
        extraVars: receipt.bill
          ? { no_pesanan: receipt.bill.label, total: formatIdr(receipt.bill.total), link: receipt.link }
          : { no_pesanan: snapshot.orderNo, total: formatIdr(snapshot.grandTotal), link: receipt.link },
        ...(snapshot.senderName ? { sender: snapshot.senderName } : {}),
        receiptLines: await receiptLines(trx, program ?? null, snapshot.merchantId, input.customerId, receipt.phone),
      }),
    );
  }
  return outcomes;
}

/**
 * What a struk carries under its text (ADR-091, part e), only while the merchant's "Balas pesan tamu di
 * WhatsApp" switch is on: "Balas POIN untuk cek poin." in points mode, and the request for promo consent
 * for a guest without WhatsApp promo consent whose own number this is (a YA from another number could not
 * be matched to the guest). Neither is a promo: no reward, no gain (ADR-071, ADR-085).
 */
async function receiptLines(
  trx: CrmTx,
  program: { wa_replies_on: boolean; mode: string } | null,
  merchantId: string,
  customerId: string,
  phone: string,
): Promise<{ check: "points" | "stamps"; consentAsk: boolean } | undefined> {
  if (!program?.wa_replies_on) return undefined;
  const consent = await trx
    .selectFrom("crm_current_consents")
    .select("granted")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("channel", "=", "whatsapp")
    .where("purpose", "=", "marketing")
    .executeTakeFirst();
  const own = await trx
    .selectFrom("crm_identities")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("kind", "=", "phone")
    .where("value", "=", phone)
    .executeTakeFirst();
  // Only a guest with no consent row at all is asked: one who said BERHENTI is not asked again (owner, 4 Nov).
  // The check word follows the mode: POIN in points mode, STEMPEL in stamp mode, never both (PM CRM, 4 Nov).
  return { check: program.mode === "stamps" ? "stamps" : "points", consentAsk: consent === undefined && Boolean(own) };
}

/**
 * At most one warning per saved text an hour, not one per struk (review 5600712399). Per server
 * process, which is enough to notice; the map stays small (one entry per template).
 */
const WARN_EVERY_MS = 3600_000;
const warned = new Map<string, number>();
export function warnOnce(templateId: string, warn: () => void, now = Date.now()): void {
  const last = warned.get(templateId);
  if (last !== undefined && now - last < WARN_EVERY_MS) return;
  if (warned.size > 1_000) warned.clear();
  warned.set(templateId, now);
  warn();
}

/** Tests start each case with no warning given yet. */
export const forgetReceiptWarnings = () => warned.clear();
