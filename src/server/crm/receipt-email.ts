import { formatIdr } from "@/lib/ordering/cart";
import { receiptDetailError } from "@/lib/crm/receipt-detail";
import { receiptTextError } from "@/lib/crm/style-text";
import type { OrderSnapshot } from "./contracts";
import type { CrmTx } from "./db";
import { enqueueMessage, type EnqueueOutcome } from "./messaging";
import { receiptStyle } from "./receipts";
import { ensureStyleTemplate, findStyle, receiptStyleKey } from "./styles";

/** No struk email before this moment: 5 Nov 2026, 09.00 WIB (owner, 4 Nov). */
export const EMAIL_RECEIPTS_FROM = new Date("2026-11-05T02:00:00Z");
/** The WhatsApp struk goes first and stays the main channel: the email waits this long behind it. */
export const EMAIL_AFTER_WHATSAPP_MS = 2 * 60_000;

type Env = Record<string, string | undefined>;

/** Off unless EMAIL_RECEIPTS=on, and never before `EMAIL_RECEIPTS_FROM`, whatever the switch says. */
export function emailReceiptsOpen(env: Env, now: Date): boolean {
  return env.EMAIL_RECEIPTS?.trim().toLowerCase() === "on" && now >= EMAIL_RECEIPTS_FROM;
}

export const emailReceiptDedupeKey = (snapshot: { orderId: string; billId?: string | null }, hasBill: boolean) =>
  hasBill && snapshot.billId ? `receipt-email:bill:${snapshot.billId}` : `receipt-email:${snapshot.orderId}`;

/**
 * The struk by email (ADR-071 amendment), queued in the transaction that queued the WhatsApp struk.
 * Rules from PM CRM (4 Nov):
 * - only when a WhatsApp struk is due for the order (WhatsApp stays the main channel; the email waits behind it);
 * - only to an email address the guest confirmed, and it is a transactional message: no promo consent, no promo line;
 * - one per order, or one per table bill with every round of it;
 * - never for a test customer; the platform's daily email budget (`email-budget.ts`) is spent at send time, struks first, so a struk over budget waits for tomorrow;
 * - off by default, and not before 5 Nov 2026, 09.00 WIB.
 */
export async function queueEmailReceipt(
  trx: CrmTx,
  input: { snapshot: OrderSnapshot; customerId: string; now: Date; env?: Env },
): Promise<EnqueueOutcome | "off" | "not_due" | "no_address" | "invalid"> {
  const env = input.env ?? process.env;
  const { snapshot, now } = input;
  if (!emailReceiptsOpen(env, now)) return "off";
  const detail = snapshot.emailReceipt;
  const due = snapshot.receipts?.[0];
  if (!detail || !due) return "not_due";
  if (receiptDetailError(detail)) return "invalid";

  const customer = await trx.selectFrom("crm_customers").select("is_test").where("merchant_id", "=", snapshot.merchantId).where("id", "=", input.customerId).executeTakeFirst();
  if (!customer || customer.is_test) return "not_due";
  // The newest address the guest confirmed; an address only typed on the order does not count.
  const address = await trx
    .selectFrom("crm_identities")
    .select("value")
    .where("merchant_id", "=", snapshot.merchantId)
    .where("customer_id", "=", input.customerId)
    .where("kind", "=", "email")
    .where("verified_at", "is not", null)
    .orderBy("verified_at", "desc")
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  if (!address) return "no_address";

  const dedupeKey = emailReceiptDedupeKey(snapshot, Boolean(due.bill));
  const earlier = await trx.selectFrom("crm_messages").select("id").where("merchant_id", "=", snapshot.merchantId).where("dedupe_key", "=", dedupeKey).executeTakeFirst();
  if (earlier) return "duplicate";

  const key = receiptStyleKey(await receiptStyle(trx, snapshot.merchantId));
  const saved = await ensureStyleTemplate(trx, snapshot.merchantId, key, "email");
  // As for the WhatsApp struk: a saved text that carries a voucher or a link is replaced by the default.
  const template = receiptTextError(saved.subject, saved.body) ? { ...saved, body: findStyle(key)!.body, subject: findStyle(key)!.subject } : saved;
  return enqueueMessage(trx, {
    merchantId: snapshot.merchantId,
    customerId: input.customerId,
    template,
    dedupeKey,
    now,
    toAddress: address.value,
    sendAfter: new Date(Math.max(now.getTime() + EMAIL_AFTER_WHATSAPP_MS, EMAIL_RECEIPTS_FROM.getTime())),
    extraVars: { no_pesanan: detail.orderNo, total: formatIdr(detail.total), link: detail.link },
    receipt: detail,
    ...(snapshot.senderName ? { sender: snapshot.senderName } : {}),
  });
}
