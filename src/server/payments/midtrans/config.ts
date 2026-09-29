/*
 * Midtrans environments, hosts and key formats. Assumptions from Midtrans's public docs, to confirm
 * against the merchant's sandbox account:
 * - Snap (token creation and snap.js) lives on app.sandbox.midtrans.com / app.midtrans.com;
 * - the Core API (status checks) lives on api.sandbox.midtrans.com / api.midtrans.com;
 * - sandbox keys start with "SB-Mid-server-" / "SB-Mid-client-", production keys with
 *   "Mid-server-" / "Mid-client-".
 */

export const MIDTRANS_ENVIRONMENTS = ["sandbox", "production"] as const;
export type MidtransEnvironment = (typeof MIDTRANS_ENVIRONMENTS)[number];

export const isMidtransEnvironment = (value: unknown): value is MidtransEnvironment =>
  value === "sandbox" || value === "production";

export const MIDTRANS_HOSTS: Record<MidtransEnvironment, { app: string; api: string }> = {
  sandbox: { app: "https://app.sandbox.midtrans.com", api: "https://api.sandbox.midtrans.com" },
  production: { app: "https://app.midtrans.com", api: "https://api.midtrans.com" },
};

/** The Snap script the guest page loads, with the merchant's client key on its tag. */
export const snapScriptUrl = (environment: MidtransEnvironment) => `${MIDTRANS_HOSTS[environment].app}/snap/snap.js`;

const KEY = /^[A-Za-z0-9_-]{8,128}$/;

/** Checks a key's shape and that it belongs to the chosen environment. Returns an Indonesian message, or null when it looks right. */
export function midtransKeyProblem(kind: "server" | "client", key: string, environment: MidtransEnvironment): string | null {
  const label = kind === "server" ? "Server key" : "Client key";
  if (!KEY.test(key)) return `${label} Midtrans tidak valid.`;
  const sandbox = key.startsWith(`SB-Mid-${kind}-`);
  const production = key.startsWith(`Mid-${kind}-`);
  if (!sandbox && !production) return `${label} Midtrans diawali "SB-Mid-${kind}-" (sandbox) atau "Mid-${kind}-" (production).`;
  if (sandbox && environment === "production") return `${label} ini untuk sandbox, tetapi mode yang dipilih production.`;
  if (production && environment === "sandbox") return `${label} ini untuk production, tetapi mode yang dipilih sandbox.`;
  return null;
}
