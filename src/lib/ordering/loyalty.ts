import type { OrderingCopy } from "./copy";
import type { OrderFailure, OrderResult } from "./guest-order";

/*
 * The guest page's side of loyalty (ADR-035): the shapes the loyalty routes answer with, and the
 * requests. The server decides everything; the browser only shows it and never sees the full number.
 */

type LoyaltyDiscountType = "percent" | "amount" | "free_dish";

interface LoyaltyVoucher {
  code: string;
  name: string;
  discountType: LoyaltyDiscountType;
  value: number;
  maxDiscount: number | null;
  minSpend: number;
  expiresAt: string;
  channels: string[] | null;
}

interface LoyaltyReward {
  programId: string;
  name: string;
  pointsCost: number;
  discountType: LoyaltyDiscountType;
  value: number;
  maxDiscount: number | null;
  minSpend: number;
  affordable: boolean;
}

export interface LoyaltyMember {
  firstName: string | null;
  points: number;
  pointsValue: number;
  tier: { name: string; color: string; rank: number } | null;
  nextTier: { name: string; remainingSpend: number } | null;
  nextExpiry: { points: number; expiresAt: string } | null;
  vouchers: LoyaltyVoucher[];
  rewards: LoyaltyReward[];
  /** Stamp mode (#405): the stamps on the current card; null in points mode. */
  stampCard?: { filled: number; perCard: number; waitingVerification: boolean; waitingReward?: boolean } | null;
}

export interface LoyaltyView {
  active: boolean;
  requiresVerification: boolean;
  verificationAvailable: boolean;
  /** Whether points are offered here at all; false hides the points button and the voucher field. */
  available: boolean;
  /** The signed-in number, masked by the server. */
  session: { phone: string; verified: boolean } | null;
  /** Points and personal vouchers can be spent: only from a number verified by WhatsApp code (ADR-064). */
  canSpend: boolean;
  member: LoyaltyMember | null;
  /** A verified number whose data was erased: the sheet offers "Daftar lagi" (#748). */
  erased?: boolean;
  /** How the programme rewards visits; points when absent (#405). */
  mode?: "points" | "stamps";
  stampsPerCard?: number;
  /** The optional email of a verified member (#630), masked; absent or null where the sheet offers none. */
  email?: LoyaltyEmail | null;
}

/** `pending` waits for the link in the confirmation email; `promo` gets email promos; `no_promo` has an address without them. */
export interface LoyaltyEmail {
  status: "none" | "pending" | "promo" | "no_promo";
  address: string | null;
  /** Only on `pending`: whether the promo box was ticked for the link still to open (#665). */
  wantsPromo?: boolean;
}

export type IdentifyAnswer = { state: "code_sent"; phone: string; expiresAt: string; email?: string } | { state: "signed_in"; loyalty: LoyaltyView };

const base = (slug: string) => `/order/${encodeURIComponent(slug)}/loyalty`;

async function call<T>(url: string, init: RequestInit, pick: (json: Record<string, unknown>) => T): Promise<OrderResult<T>> {
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store", ...init, headers: init.body ? { "content-type": "application/json" } : undefined });
  } catch {
    return { ok: false, error: { code: "network", message: "" } };
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json) {
    const error = (json?.error as OrderFailure | undefined) ?? { code: response.status >= 500 ? "other" : "network", message: "" };
    return { ok: false, error };
  }
  return { ok: true, value: pick(json) };
}

export function fetchLoyalty(slug: string) {
  return call<LoyaltyView>(base(slug), { method: "GET" }, (json) => json.loyalty as LoyaltyView);
}

/** Signs a typed number in, or with `phone` null asks for a code to the signed-in number, to spend points. */
export function identifyMember(slug: string, phone: string | null) {
  const body = phone === null ? { verify: true } : { phone };
  return call<IdentifyAnswer>(`${base(slug)}/identify`, { method: "POST", body: JSON.stringify(body) }, (json) =>
    json.state === "code_sent"
      ? { state: "code_sent", phone: String(json.phone), expiresAt: String(json.expiresAt), ...(json.via === "email" && json.email ? { email: String(json.email) } : {}) }
      : { state: "signed_in", loyalty: json.loyalty as LoyaltyView },
  );
}

/** Checks the code; `phone` null means the signed-in number. `rejoin` is "Daftar lagi" after erasure (#748), with `promo` for the WhatsApp promo box. */
export function verifyMember(slug: string, phone: string | null, code: string, rejoin?: { promo: boolean }) {
  const body = { ...(phone === null ? { code } : { phone, code }), ...(rejoin ? { rejoin: true, promo: rejoin.promo } : {}) };
  return call<LoyaltyView>(`${base(slug)}/verify`, { method: "POST", body: JSON.stringify(body) }, (json) => json.loyalty as LoyaltyView);
}

export function redeemMemberReward(slug: string, programId: string, idempotencyKey: string) {
  return call<{ voucher: { code: string; pointsSpent: number; expiresAt: string; duplicate: boolean }; loyalty: LoyaltyView }>(
    `${base(slug)}/rewards`,
    { method: "POST", body: JSON.stringify({ programId, idempotencyKey }) },
    (json) => ({ voucher: json.voucher as { code: string; pointsSpent: number; expiresAt: string; duplicate: boolean }, loyalty: json.loyalty as LoyaltyView }),
  );
}

/** A one-time member QR for the cashier (#403): verified sessions only; a new one every `refreshInSeconds`. */
export function fetchMemberQr(slug: string) {
  return call<{ token: string; expiresAt: string; refreshInSeconds: number }>(`${base(slug)}/member-qr`, { method: "POST", body: "{}" }, (json) => ({
    token: String(json.token),
    expiresAt: String(json.expiresAt),
    refreshInSeconds: Number(json.refreshInSeconds),
  }));
}

/** Asks for a confirmation link to `email` (#630); `promo` is the separate promo box. */
export function requestMemberEmail(slug: string, email: string, promo: boolean) {
  return call<{ address: string; loyalty: LoyaltyView }>(`${base(slug)}/email`, { method: "POST", body: JSON.stringify({ email, promo }) }, (json) => ({
    address: String((json.email as { address?: unknown } | undefined)?.address ?? ""),
    loyalty: json.loyalty as LoyaltyView,
  }));
}

/** "Berhenti terima promo email" (#630). */
export function stopMemberEmailPromo(slug: string) {
  return call<LoyaltyView>(`${base(slug)}/email`, { method: "DELETE" }, (json) => json.loyalty as LoyaltyView);
}

export function signOutMember(slug: string) {
  return call<true>(base(slug), { method: "DELETE" }, () => true);
}

/** Whether the guest can use points and vouchers now, as far as the page knows. */
export function memberReady(view: LoyaltyView | null): boolean {
  return Boolean(view?.available && view.session && (!view.requiresVerification || view.session.verified));
}

/** The loyalty sheet's sentences in the programme's unit: stempel in stamp mode, poin otherwise (#557 QA S4). */
export function loyaltyText(copy: OrderingCopy, mode: LoyaltyView["mode"]) {
  const loyalty = copy.loyalty;
  if (mode !== "stamps") return loyalty;
  return { ...loyalty, ...loyalty.stamps.words, earnOnly: loyalty.stamps.earnOnly, verifyToView: loyalty.stamps.verifyToView };
}
