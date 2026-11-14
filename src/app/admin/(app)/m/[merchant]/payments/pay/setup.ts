import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import { payClientFor } from "@/server/payments/pay/client";
import { payConfigFromEnv, type PayConfig } from "@/server/payments/pay/config";
import type { PaySetup } from "@/server/payments/pay/client";

/** The only gateway Studio offers for now (ADR-112: nothing else is approved). */
export const PAY_PROVIDER = "singapay";

export type PayPageData = { ok: true; setup: PaySetup; config: PayConfig } | { ok: false; kind: "not_configured" | "not_registered" | "unreachable" };

/** What the Servana Pay pages show: the merchant's setup in Pay, or the reason there is none. */
export async function loadPaySetup(merchantId: string): Promise<PayPageData> {
  const pay = payClientFor(merchantId);
  const config = payConfigFromEnv();
  if (!pay || !config) return { ok: false, kind: "not_configured" };
  try {
    return { ok: true, setup: await pay.getSetup(), config };
  } catch (error) {
    if (!(error instanceof PaymentProviderError)) throw error;
    return { ok: false, kind: payFailureKind(error) };
  }
}

/** Why a Pay call failed: the merchant is not registered there (staff must ask the operator), or Pay is unreachable (a reload may help). */
export function payFailureKind(error: PaymentProviderError): "not_registered" | "unreachable" {
  const code = (error.detail as { code?: string | null } | undefined)?.code;
  return code === "merchant_not_granted" || code === "merchant_not_found" ? "not_registered" : "unreachable";
}

export const NOT_READY_TEXT = {
  not_configured: "Hubungi operator Servana untuk mengaktifkannya. Pengaturan pembayaran muncul di sini setelah tersambung.",
  not_registered: "Merchant ini belum didaftarkan di Servana Pay. Hubungi operator Servana.",
  unreachable: "Servana Pay tidak bisa dihubungi sekarang. Muat ulang sebentar lagi.",
} as const;

export const NOT_READY_TITLE = {
  not_configured: "Servana Pay belum tersambung ke Studio",
  not_registered: "Merchant belum terdaftar di Servana Pay",
  unreachable: "Servana Pay sedang tidak bisa dihubungi",
} as const;
