import { getPayClient, payConfigFromEnv, PayError, type PayConfig, type PaySetup } from "@/server/payments/pay-client";

export type PayPageData = { ok: true; setup: PaySetup; config: PayConfig } | { ok: false; kind: "not_configured" | "not_registered" | "unreachable" };

/** What the Servana Pay pages show: the merchant's setup in Pay, or the reason there is none. */
export async function loadPaySetup(merchantId: string): Promise<PayPageData> {
  const client = getPayClient();
  const config = payConfigFromEnv();
  if (!client || !config) return { ok: false, kind: "not_configured" };
  try {
    return { ok: true, setup: await client.getSetup(merchantId), config };
  } catch (error) {
    if (!(error instanceof PayError)) throw error;
    return { ok: false, kind: error.code === "merchant_not_granted" || error.code === "merchant_not_found" ? "not_registered" : "unreachable" };
  }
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
