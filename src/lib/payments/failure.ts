import { PaymentProviderError } from "@/lib/integrations/payment-provider";

/*
 * Why a gateway did not open a payment, in terms a guest can act on (#1513). Pure, so order placement, the guest page and tests
 * share one table. Servana Pay answers 422 `amount_out_of_range` (with `details.min` and `details.max`, or `details.side`
 * when the gateway itself refused the amount) and 422 `phone_invalid`; anything else is a timeout (retryable) or a plain refusal.
 */

export type PaymentFailureReason = "below_minimum" | "above_maximum" | "phone_invalid" | "method_unavailable" | "timeout" | "refused";

export interface PaymentFailure {
  reason: PaymentFailureReason;
  /** The smallest total the method takes, when known. */
  min?: number;
  /** The largest total the method takes, when known. */
  max?: number;
}

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);

export function classifyPaymentFailure(error: PaymentProviderError, amount: number): PaymentFailure {
  const detail = (error.detail ?? {}) as { code?: unknown; details?: Record<string, unknown> };
  const details = detail.details ?? {};
  if (detail.code === "amount_out_of_range") {
    const min = num(details.min);
    const max = num(details.max);
    if (min !== undefined && amount < min) return { reason: "below_minimum", min, ...(max !== undefined ? { max } : {}) };
    if (max !== undefined && amount > max) return { reason: "above_maximum", ...(min !== undefined ? { min } : {}), max };
    if (details.side === "min") return { reason: "below_minimum" };
    if (details.side === "max") return { reason: "above_maximum" };
  }
  if (detail.code === "phone_invalid") return { reason: "phone_invalid" };
  if (detail.code === "method_not_enabled") return { reason: "method_unavailable" };
  // The gateway answered and said no: asking again will not help, so it is never "no answer".
  if (detail.code === "provider_refused") return { reason: "refused" };
  return { reason: error.retryable ? "timeout" : "refused" };
}

/** What a guest calls a payment method (`va_bca` is "Virtual Account"). */
export function methodLabel(code: string | null | undefined): string {
  if (!code) return "metode ini";
  if (code === "qris") return "QRIS";
  if (code.startsWith("va_")) return "Virtual Account";
  const wallets: Record<string, string> = { dana: "DANA", ovo: "OVO", shopeepay: "ShopeePay", gopay: "GoPay", card: "kartu" };
  return wallets[code] ?? "metode ini";
}

export const rp = (amount: number) => `Rp${amount.toLocaleString("id-ID")}`;

const NEXT = "Tambah pesanan atau pilih Bayar di kasir.";

/** The guest's message, in Indonesian: what happened, whether money moved, and what to do next. Nothing was charged in any of these cases. */
export function paymentFailureMessage(failure: PaymentFailure, ctx: { amount: number; method?: string | null }): string {
  const method = methodLabel(ctx.method);
  switch (failure.reason) {
    case "below_minimum":
      return failure.min !== undefined
        ? `Total ${rp(ctx.amount)} di bawah minimal bayar online lewat ${method}, yaitu ${rp(failure.min)}. ${NEXT} Belum ada uang yang ditarik.`
        : `Total ${rp(ctx.amount)} terlalu kecil untuk bayar online lewat ${method}. ${NEXT} Belum ada uang yang ditarik.`;
    case "above_maximum":
      return failure.max !== undefined
        ? `Total ${rp(ctx.amount)} melewati batas bayar online lewat ${method}, yaitu ${rp(failure.max)}. Pilih cara bayar lain atau bayar di kasir. Belum ada uang yang ditarik.`
        : `Total ${rp(ctx.amount)} terlalu besar untuk bayar online lewat ${method}. Pilih cara bayar lain atau bayar di kasir. Belum ada uang yang ditarik.`;
    case "phone_invalid":
      return `Nomor HP untuk ${method} belum benar. Periksa nomornya (contoh 0812xxxxxxxx), lalu coba lagi. Belum ada uang yang ditarik.`;
    case "method_unavailable":
      return `${method === "metode ini" ? "Cara bayar ini" : method} baru saja tidak tersedia. Pilih cara bayar lain atau bayar di kasir. Belum ada uang yang ditarik.`;
    case "timeout":
      return "Penyedia pembayaran belum menjawab. Belum ada uang yang ditarik. Coba lagi sebentar lagi, atau pilih Bayar di kasir.";
    case "refused":
      return `Penyedia pembayaran tidak bisa memproses ${method === "metode ini" ? "pembayaran ini" : `pembayaran lewat ${method}`}. Belum ada uang yang ditarik. Pilih cara bayar lain atau bayar di kasir.`;
  }
}
