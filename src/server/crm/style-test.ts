import { createHash } from "node:crypto";
import type { CrmConn } from "./db";
import type { EmailSender } from "./contracts";
import { composeEmail } from "./email-envelope";
import { CrmError } from "./errors";
import { senderNameFor } from "./sender-names";
import { ProviderError, ProviderNotConfigured, type MessageSender } from "./sender";
import { sentSubject } from "./messaging";
import { effectiveStyleText, findStyle } from "./styles";
import { withStopLine } from "./wa-guard";
import { fillMessage, firstNameOrKak } from "@/lib/crm/fill-message";
import { rewardSummary, voucherVariables } from "@/lib/crm/reward-sentence";
import type { StyleTextChannel } from "@/lib/crm/style-text";
import { formatIdr } from "@/lib/ordering/cart";
import { receiptDetailError, type ReceiptDetail } from "@/lib/crm/receipt-detail";
import { receiptBaseUrl, shortReceiptLink } from "@/server/receipts/links";
import { chooseSender } from "@/server/whatsapp/choose-sender";

/*
 * "Kirim tes" in Isi pesan (#539): the saved text of one style on one channel, filled with sample data,
 * sent at once to the staff member's own address. Nothing is queued and no customer is involved:
 * an email goes to the signed-in account's address, a WhatsApp to their own number that agreed to the
 * daily summary (the #259 rule for samples). The caller resolves the address and passes the rate as
 * `spend`, which runs only when a send is attempted.
 */

export const STYLE_TEST_PREFIX = "[Tes] ";

/** The sample voucher: obviously not a real code, so a test never reads as a promise. */
const SAMPLE_PROGRAM = { name: "", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 50_000 } as const;
export const SAMPLE_CODE = "CONTOH-123";

/** Reserved for examples (RFC 2606): a sample link leads nowhere and says so. Shared by the test send and the editor preview. */
export const SAMPLE_SITE = "https://contoh.example";

/**
 * The order number, total and receipt link a struk text shows (#402). The sample fills them like the
 * real send does, so a test never reads "Struk pesanan () bisa dilihat di  ya." The link is the short
 * form of the real one, /order/<slug>/s/<code>, on the merchant's own slug and the configured address only
 * when that is https, otherwise the sample site (a placeholder host where none is set); the code is not a real one.
 */
export function sampleReceiptVars(merchantSlug: string, env: Record<string, string | undefined>): Record<string, string> {
  // The sample link follows ORDER_BASE_URL on purpose, but only when it is https: the "Kirim tes" button then shows the address a real struk of this merchant would carry.
  // A struk email carries only an https link, so any other address (a development http one) falls back to the sample site (the test still sends).
  const base = receiptBaseUrl(env);
  return { no_pesanan: "A-012", total: formatIdr(40_000), link: shortReceiptLink(base?.startsWith("https://") ? base : SAMPLE_SITE, merchantSlug, "CONTOH123") };
}

/**
 * The lines the sample struk email shows: two example items that add up to the sample total (Rp40.000), named
 * as examples so no menu is made up. `vars` are the sample receipt variables, which hold the number and the link.
 */
export function sampleReceiptDetail(vars: Record<string, string>, branch: string): ReceiptDetail {
  return {
    orderNo: vars.no_pesanan ?? "",
    branch,
    lines: [
      { name: "Contoh menu 1", qty: 2, lineTotal: 30_000, depth: 0 },
      { name: "Contoh menu 2", qty: 1, lineTotal: 10_000, depth: 0 },
    ],
    subtotal: 40_000,
    discount: 0,
    total: 40_000,
    link: vars.link ?? "",
    orderMode: "Ambil sendiri",
    payment: "QRIS",
  };
}

/**
 * The provider's idempotency key for one test: the editor keeps one nonce per open text until the
 * server answers, so a double click or a retry after a lost answer sends once.
 */
export function styleTestId(merchantId: string, nonce: string): string {
  const hex = createHash("sha256").update(`style-test:${merchantId}:${nonce}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface StyleTestInput {
  merchantId: string;
  /** The merchant's public slug, for the sample receipt link. */
  merchantSlug: string;
  key: string;
  channel: StyleTextChannel;
  /** The staff member's own address: E.164 phone for WhatsApp, email address for email. */
  to: string;
  /** Their first name, for {{nama}}. */
  firstName: string;
  nonce: string;
  now: Date;
  /** Who the email says it is from, and its brand. */
  emailSender: EmailSender | null;
  /**
   * Spends one of the person's tests, called once every check has passed and right before the
   * provider: a refusal here (not connected, unknown text) costs nothing. Not allowed means over the
   * limit. A retry of the same nonce is not counted again (QA on #600), and `release` gives the test
   * back when the provider refuses it, since nothing was sent (Hermes on #600).
   */
  /** Where the OpenWA config is read from; the process environment when the caller says nothing. */
  env?: Record<string, string | undefined>;
  spend?: () => Promise<{ allowed: boolean; release?: () => Promise<void> }>;
}

/** Sends the test, or throws a CrmError the editor shows as written. */
export async function sendStyleTest(db: CrmConn, sender: MessageSender | null, input: StyleTestInput): Promise<void> {
  const style = findStyle(input.key);
  if (!style) throw new CrmError("Pesan ini tidak dikenal. Muat ulang halaman.", "not_found");
  const channelName = input.channel === "whatsapp" ? "WhatsApp" : "Email";
  if (!sender?.channels.includes(input.channel)) throw new CrmError(`${channelName} belum tersambung. Kirim tes bisa dipakai setelah tersambung.`);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(input.nonce)) throw new CrmError("Muat ulang halaman, lalu coba lagi.");

  const row = await db
    .selectFrom("crm_message_templates")
    .select(["style_key", "channel", "subject", "body", "body_edited_at", "provider_template_name"])
    .where("merchant_id", "=", input.merchantId)
    .where("channel", "=", input.channel)
    .where("style_key", "=", input.key)
    .executeTakeFirst();
  // The saved text, as a customer would get it now; a style never edited reads the default.
  const text = row ? effectiveStyleText(row) : { subject: input.channel === "email" ? style.subject : null, body: style.body };

  const senderName = input.emailSender ? senderNameFor(input.emailSender.names, input.emailSender.firstStoreId) : "kami";
  const voucher = { code: SAMPLE_CODE, expiresAt: new Date(input.now.getTime() + 7 * 86_400_000) };
  const vars: Record<string, string> = {
    ...sampleReceiptVars(input.merchantSlug, input.env ?? process.env),
    nama: firstNameOrKak(input.firstName),
    cabang: senderName,
    poin: "1.250",
    poin_hangus: "120",
    tier: "Silver",
    ...voucherVariables(SAMPLE_PROGRAM, voucher, { bold: input.channel === "whatsapp" }),
  };
  const receipt = style.key.startsWith("receipt.order.") && input.channel === "email" ? sampleReceiptDetail(vars, senderName) : null;
  // A struk with a hole ("sebesar  dapat dilihat di .") is never sent, not even as a test.
  if (style.key.startsWith("receipt.order.") && (!vars.no_pesanan?.trim() || !vars.total?.trim() || !vars.link?.trim())) throw new CrmError("Contoh struk belum lengkap. Tes tidak dikirim.");
  const why = receipt ? receiptDetailError(receipt) : null;
  if (why) throw new CrmError(`Contoh struk belum lengkap. ${why}`);
  let body = fillMessage(text.body, vars);
  const id = styleTestId(input.merchantId, input.nonce);
  let release: (() => Promise<void>) | undefined;
  const spend = async () => {
    if (!input.spend) return;
    const spent = await input.spend();
    if (!spent.allowed) throw new CrmError("Sudah 10 tes dalam satu jam. Coba lagi nanti.");
    release = spent.release;
  };

  try {
    if (input.channel === "whatsapp") {
      // A promo goes with the line the owner cannot remove, so the test shows it too.
      if (style.purpose === "marketing") body = withStopLine(body);
      const chosen = await chooseSender(db, { merchantId: input.merchantId, purpose: "transactional", kind: "style_test", now: input.now }, { shared: { sender, guard: null }, env: input.env ?? process.env });
      if (!chosen.ok) throw new CrmError("WhatsApp belum tersambung. Kirim tes bisa dipakai setelah tersambung.");
      await spend();
      await chosen.sender.send({ id, channel: "whatsapp", to: input.to, subject: null, body, purpose: "transactional" });
      return;
    }
    const subject = `${STYLE_TEST_PREFIX}${sentSubject(text.subject, vars) ?? style.label}`;
    const store = input.emailSender?.firstStoreId ? input.emailSender.stores[input.emailSender.firstStoreId] : undefined;
    // Built as the customer gets it, footer and button included (QA of #594). It goes to staff, so the
    // unsubscribe words carry no link, and the provider sends it as an account email (no one-click headers).
    const built = composeEmail({
      purpose: style.purpose,
      sample: true,
      subject,
      body,
      identity: { senderName, address: store?.address ?? null, contact: store?.phone ?? null },
      unsubscribe: null,
      brand: input.emailSender?.brand,
      orderUrl: input.emailSender?.orderUrl,
      receipt,
      reward: text.body.includes("{{hadiah}}") ? { sentence: vars.hadiah, code: SAMPLE_CODE, summary: rewardSummary(SAMPLE_PROGRAM, voucher)! } : null,
    });
    await spend();
    await sender.send({
      id,
      channel: "email",
      to: input.to,
      subject,
      body: built.text,
      purpose: "transactional",
      email: { fromName: senderName, headers: built.headers, html: built.html },
    });
  } catch (error) {
    // Nothing went out: the test is given back.
    if (error instanceof ProviderNotConfigured || error instanceof ProviderError) await release?.();
    if (error instanceof ProviderNotConfigured) throw new CrmError(`${channelName} belum siap mengirim: ${error.message}`);
    if (error instanceof ProviderError) throw new CrmError(`Tes belum terkirim: ${channelName} menolak pesannya. Coba lagi nanti.`);
    throw error;
  }
}
