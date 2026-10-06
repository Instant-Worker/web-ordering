/*
 * The status page's requests for a paid order's prize campaign (ADR-048). The server decides who
 * plays and draws; the page only shows what it is told. Before a draw the server sends the offer
 * alone, so the result is not in the page until the guest plays.
 */

export type GuestWinPrize = { type: "points"; points: number } | { type: "voucher"; name: string };

export interface GuestWinOffer {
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

const url = (merchantSlug: string, orderId: string) =>
  `/order/${encodeURIComponent(merchantSlug)}/orders/${encodeURIComponent(orderId)}/campaign`;

export async function fetchWinState(merchantSlug: string, orderId: string): Promise<GuestWinState | null> {
  try {
    const response = await fetch(url(merchantSlug, orderId), { cache: "no-store" });
    if (!response.ok) return null;
    return (await response.json()) as GuestWinState;
  } catch {
    return null;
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

export const playWin = (merchantSlug: string, orderId: string) => post(merchantSlug, orderId, { action: "draw" });

export const claimWin = (merchantSlug: string, orderId: string, phone: string) => post(merchantSlug, orderId, { action: "claim", phone });
