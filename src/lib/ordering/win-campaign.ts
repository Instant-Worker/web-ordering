/*
 * The status page's requests for a paid order's prize campaign (ADR-048). The server decides who
 * plays and draws; the page only shows what it is told. Before a draw the server sends the offer
 * alone, so the result is not in the page until the guest plays.
 */

export type GuestWinPrize = { type: "points"; points: number } | { type: "voucher"; name: string };

export interface GuestWinOffer {
  campaignId: string;
  campaignName: string;
  kind: "direct" | "scratch";
  prize: GuestWinPrize;
}

export interface GuestWinDraw extends GuestWinOffer {
  outcome: "won" | "lost";
  prizeStatus: "awarded" | "unclaimed" | null;
  voucherCode: string | null;
  voucherExpiresAt: string | null;
}

export interface GuestWinState {
  offer: GuestWinOffer | null;
  draw: GuestWinDraw | null;
}

export type WinResult = { ok: true; draw: GuestWinDraw } | { ok: false; code: string };

/** Every code the guest has copy for; any other code reads as `other`. */
export const WIN_ERROR_CODES = [
  "invalid",
  "invalid_contact",
  "number_erased",
  "not_found",
  "order_not_paid",
  "program_inactive",
  "program_ended",
  "not_eligible",
  "rate_limited",
  "network",
  "other",
] as const;
export type WinErrorCode = (typeof WIN_ERROR_CODES)[number];

export function winErrorText(errors: Record<WinErrorCode, string>, code: string): string {
  return (WIN_ERROR_CODES as readonly string[]).includes(code) ? errors[code as WinErrorCode] : errors.other;
}

/**
 * What the GET said: the state, `none` when the server answered that there is nothing to show (an
 * unknown order or a refusal), or `failed` when the request did not get an answer worth trusting (a
 * dropped connection or a server error), which is worth asking again.
 */
export type WinStateResult = { kind: "state"; state: GuestWinState } | { kind: "none" } | { kind: "failed" };

const url = (merchantSlug: string, orderId: string) =>
  `/order/${encodeURIComponent(merchantSlug)}/orders/${encodeURIComponent(orderId)}/campaign`;

export async function fetchWinState(merchantSlug: string, orderId: string): Promise<WinStateResult> {
  try {
    const response = await fetch(url(merchantSlug, orderId), { cache: "no-store" });
    if (response.status >= 500 || response.status === 429) return { kind: "failed" };
    if (!response.ok) return { kind: "none" };
    return { kind: "state", state: (await response.json()) as GuestWinState };
  } catch {
    return { kind: "failed" };
  }
}

async function post(merchantSlug: string, orderId: string, body: Record<string, string>): Promise<WinResult> {
  try {
    const response = await fetch(url(merchantSlug, orderId), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await response.json().catch(() => null)) as { draw?: GuestWinDraw; error?: { code?: string } } | null;
    if (response.ok && json?.draw) return { ok: true, draw: json.draw };
    return { ok: false, code: json?.error?.code ?? "other" };
  } catch {
    return { ok: false, code: "network" };
  }
}

/** Plays the campaign the guest was shown; the server refuses (`not_eligible`) when it no longer runs. */
export const playWin = (merchantSlug: string, orderId: string, campaignId: string) => post(merchantSlug, orderId, { action: "draw", campaignId });

export const claimWin = (merchantSlug: string, orderId: string, phone: string) => post(merchantSlug, orderId, { action: "claim", phone });
