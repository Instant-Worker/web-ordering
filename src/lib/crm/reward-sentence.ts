import { formatIdr } from "@/lib/ordering/cart";

/**
 * {{hadiah}} as the customer reads it (ADR-069). Pure, so the promo screen's preview and the sent
 * message come from the same words. Lives outside src/server so the browser can use it too.
 */

export const CRM_TIME_ZONE = "Asia/Jakarta";
/** {{hadiah}} for a message without a reward: an invitation, never an empty gap. */
export const NO_REWARD_SENTENCE = "Kunjungi kami kapan saja";

export function formatDateId(date: Date): string {
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: CRM_TIME_ZONE }).format(date);
}

/**
 * The reward in one sentence, without a closing full stop (the styles add it). Amounts are integer
 * rupiah; the code and the date are the voucher's own. A free item reads "gratis Kopi Susu" when the
 * programme is named "Gratis Kopi Susu" (one-off promos are), otherwise "hadiah <name>".
 */
export function rewardSentence(
  program: { name: string; discountType: string; value: number; maxDiscount: number | null; minSpend: number } | null,
  voucher: { code: string; expiresAt: Date } | null,
): string {
  if (!program || !voucher) return NO_REWARD_SENTENCE;
  const name = program.name.trim();
  const what =
    program.discountType === "percent"
      ? `diskon ${program.value}%${program.maxDiscount ? ` (maksimal ${formatIdr(program.maxDiscount)})` : ""}`
      : program.discountType === "amount"
        ? `potongan ${formatIdr(program.value)}`
        : /^gratis\s+/i.test(name)
          ? `gratis ${name.replace(/^gratis\s+/i, "")}`
          : `hadiah ${name}`;
  const minimum = program.minSpend > 0 ? ` dengan belanja minimal ${formatIdr(program.minSpend)}` : "";
  return `Gunakan kode ${voucher.code} untuk ${what}${minimum}, berlaku sampai ${formatDateId(voucher.expiresAt)}`;
}
