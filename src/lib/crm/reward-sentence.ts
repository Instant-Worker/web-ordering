import { formatIdr } from "@/lib/ordering/cart";

/**
 * {{hadiah}} as the customer reads it (ADR-069). Pure, so the promo screen's preview and the sent
 * message come from the same words. Lives outside src/server so the browser can use it too.
 */

export const CRM_TIME_ZONE = "Asia/Jakarta";
/** {{hadiah}} for a message without a reward: an invitation, never an empty gap. */
export const NO_REWARD_SENTENCE = "Kunjungi kami kapan saja";

export function formatDateId(date: Date): string {
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: CRM_TIME_ZONE,
  }).format(date);
}

/**
 * The reward in one sentence, without a closing full stop (the styles add it). Amounts are integer
 * rupiah; the code and the date are the voucher's own. A free item reads "<item> gratis", with a
 * leading "Gratis" dropped from the programme name; it never sends the customer to the cashier,
 * because a voucher is also redeemed by QR or link. `bold` wraps the code in WhatsApp's *…* marks.
 */
export function rewardSentence(
  program: {
    name: string;
    discountType: string;
    value: number;
    maxDiscount: number | null;
    minSpend: number;
  } | null,
  voucher: { code: string; expiresAt: Date } | null,
  options: { bold?: boolean } = {},
): string {
  if (!program || !voucher) return NO_REWARD_SENTENCE;
  const name = program.name.trim();
  const conditions: string[] = [];
  if (program.discountType === "percent" && program.maxDiscount) conditions.push(`maksimal ${formatIdr(program.maxDiscount)}`);
  if (program.minSpend > 0) conditions.push(`min. belanja ${formatIdr(program.minSpend)}`);
  const what =
    program.discountType === "percent"
      ? `diskon ${program.value}%`
      : program.discountType === "amount"
        ? `potongan ${formatIdr(program.value)}`
        : `${name.replace(/^gratis\s+/i, "")} gratis`;
  const terms = conditions.length > 0 ? ` (${conditions.join(", ")})` : "";
  const code = options.bold ? `*${voucher.code}*` : voucher.code;
  return `Gunakan kode ${code} untuk ${what}${terms}, berlaku sampai ${formatDateId(voucher.expiresAt)}`;
}

type RewardProgram = Parameters<typeof rewardSentence>[0];

/**
 * The line under the code on an email's code card (#539): the value, its conditions and the last
 * day, joined by " · ". Null without a voucher, when the email shows no card.
 */
export function rewardSummary(program: RewardProgram, voucher: { code: string; expiresAt: Date } | null): string | null {
  if (!program || !voucher) return null;
  const what =
    program.discountType === "percent"
      ? `Diskon ${program.value}%`
      : program.discountType === "amount"
        ? `Potongan ${formatIdr(program.value)}`
        : `${program.name.trim().replace(/^gratis\s+/i, "")} gratis`;
  const parts = [what];
  if (program.discountType === "percent" && program.maxDiscount) parts.push(`maksimal ${formatIdr(program.maxDiscount)}`);
  if (program.minSpend > 0) parts.push(`min. belanja ${formatIdr(program.minSpend)}`);
  parts.push(`sampai ${formatDateId(voucher.expiresAt)}`);
  return parts.join(" · ");
}

/**
 * What a voucher fills in a message: {{hadiah}}, and {{kode_voucher}}, {{nilai_voucher}} and
 * {{berlaku_sampai}} when there is a voucher. Without one only the invitation is given, so the other
 * three are taken out of the text (`fillMessage`, #584) instead of sent empty.
 */
export function voucherVariables(
  program: RewardProgram,
  voucher: { code: string; expiresAt: Date } | null,
  options: { bold?: boolean } = {},
): { hadiah: string; kode_voucher?: string; nilai_voucher?: string; berlaku_sampai?: string } {
  const hadiah = rewardSentence(program, voucher, options);
  if (!program || !voucher) return { hadiah };
  return {
    hadiah,
    kode_voucher: voucher.code,
    nilai_voucher: program.discountType === "percent" ? `${program.value}%` : program.discountType === "amount" ? formatIdr(program.value) : program.name,
    berlaku_sampai: formatDateId(voucher.expiresAt),
  };
}
