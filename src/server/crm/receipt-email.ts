import { sql } from "kysely";
import { formatIdr } from "@/lib/ordering/cart";
import { receiptDetailError } from "@/lib/crm/receipt-detail";
import { receiptTextError } from "@/lib/crm/style-text";
import { captureServerMessage } from "@/server/telemetry/posthog";
import type { OrderSnapshot } from "./contracts";
import type { CrmTx } from "./db";
import { enqueueMessage, type EnqueueOutcome } from "./messaging";
import { receiptStyle } from "./receipts";
import { ensureStyleTemplate, findStyle, receiptStyleKey } from "./styles";

/** No struk email before this moment: 5 Nov 2026, 09.00 WIB (owner, 4 Nov). */
export const EMAIL_RECEIPTS_FROM = new Date("2026-11-05T02:00:00Z");
/** The WhatsApp struk goes first and stays the main channel: the email waits this long behind it. */
export const EMAIL_AFTER_WHATSAPP_MS = 2 * 60_000;
/** Resend's free plan allows 100 emails a day, shared with promos (ASSUMPTION): struks stop at 80 per merchant per 24 hours. */
export const DEFAULT_EMAIL_RECEIPTS_DAILY_MAX = 80;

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
 * - never for a test customer; at most `EMAIL_RECEIPTS_DAILY_MAX` a merchant a day;
 * - off by default, and not before 5 Nov 2026, 09.00 WIB.
 */
export async function queueEmailReceipt(
  trx: CrmTx,
  input: { snapshot: OrderSnapshot; customerId: string; now: Date; env?: Env },
): Promise<EnqueueOutcome | "off" | "not_due" | "no_address" | "over_quota" | "invalid"> {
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

  const max = Number.parseInt(env.EMAIL_RECEIPTS_DAILY_MAX ?? "", 10);
  const cap = Number.isInteger(max) && max > 0 ? max : DEFAULT_EMAIL_RECEIPTS_DAILY_MAX;
  const sent = await trx
    .selectFrom("crm_messages")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("merchant_id", "=", snapshot.merchantId)
    .where("dedupe_key", "like", "receipt-email:%")
    .where("created_at", ">", new Date(now.getTime() - 24 * 3600_000))
    .where(sql<boolean>`status <> 'suppressed'`)
    .executeTakeFirstOrThrow();
  if (Number(sent.n) >= cap) {
    captureServerMessage("Struk email not queued: the merchant's daily email struk limit is reached", { service: "crm", tags: { merchant_id: snapshot.merchantId, limit: String(cap) } });
    return "over_quota";
  }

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
