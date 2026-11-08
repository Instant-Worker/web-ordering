/*
 * What the Kak Servi route sends the web chat (ROB-02b, ADR-107). Types and one fetch only: the model, its key and
 * the menu logic stay on the server. Every name and price here is read from the database menu by the server; the
 * browser applies them to the one cart and shows no price of its own.
 */

export type KakServiAction =
  /** Put this many more in the cart (the guest said "tambah"). A `note` makes it its own line, as a note does in the cart. */
  | { type: "add"; dishId: string; name: string; qty: number; unitPriceRupiah: number; note?: string }
  /** Make the dish's plain cart line this many (the guest named the whole quantity). */
  | { type: "set"; dishId: string; name: string; qty: number; unitPriceRupiah: number; note?: string }
  /**
   * The dish has choices (or the guest named one): the customization sheet opens; nothing is guessed. It opens with the
   * quantity the guest wrote and the options they named (ids of the menu, checked by the server), so a typed "3 pedas" is not lost (#1106). `note` is the guest's own words for the line ("tanpa bawang", at most 80 letters, #1114).
   */
  | { type: "choose"; dishId: string; name: string; qty: number; options: { optionId: string; qty: number }[]; note?: string }
  /** Take the dish's whole line out of the cart (the guest said "hapus"). The browser checks its own cart: nothing in it, or several lines of the dish, is asked about and not guessed. */
  | { type: "remove"; dishId: string; name: string };

export type KakServiReply =
  | "order"
  | "ask"
  | "unclear"
  | "staff"
  | "allergy"
  | "price"
  | "off_topic"
  | "greeting"
  | "other_language"
  // Guardrails (ADR-108): fixed refusals and hand-overs; the first three of the staff ones tell the guest how to reach staff.
  | "advice"
  | "restricted"
  | "internal"
  | "secret"
  | "stay"
  | "abuse"
  | "emergency"
  | "threat"
  | "self_harm"
  | "complaint";

export type KakServiAnswer =
  | {
      kind: "reply";
      reply: KakServiReply;
      actions: KakServiAction[];
      /** The guest's own words for what could not be placed; the chat asks about each by name. */
      unmatched: string[];
      /** Names (from the menu) of dishes that are sold out or not sold here right now. */
      unavailable: string[];
      /** Names (from the menu) of dishes asked for above the per-dish limit, with that limit. */
      overLimit: { name: string; max: number }[];
    }
  /** The model is not used: the switch is off, the quota is out, or the call failed. The chat goes on without it. */
  | { kind: "off"; reason: "switch" | "quota" | "error" };

export type KakServiResult = KakServiAnswer | { kind: "limited"; scope: "session" | "ip" } | { kind: "failed" };

/** Asks the route. A network or server failure is `failed`, which the chat treats as "no model right now". */
export async function askKakServi(merchantSlug: string, text: string, channel: "dine_in" | "takeaway"): Promise<KakServiResult> {
  try {
    const response = await fetch(`/order/${encodeURIComponent(merchantSlug)}/kak-servi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, channel }),
      cache: "no-store",
    });
    if (response.status === 429) {
      const body = (await response.json().catch(() => null)) as { error?: { scope?: unknown } } | null;
      return { kind: "limited", scope: body?.error?.scope === "session" ? "session" : "ip" };
    }
    if (!response.ok) return { kind: "failed" };
    const body = (await response.json()) as KakServiAnswer;
    return body.kind === "reply" || body.kind === "off" ? body : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}
