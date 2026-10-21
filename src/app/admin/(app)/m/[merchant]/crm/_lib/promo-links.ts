/**
 * The way into the one-screen promo from Hari ini and Ringkasan (#544, spec §10 B and C). "Kirim promo"
 * opens the screen itself, not Kirim pesan, and "Mau kirim apa?" carries the owner's sentence in the
 * address, so the screen reads it on load and the owner only checks and sends: 2 taps plus typing.
 */
export const PROMO_SENTENCE_PARAM = "kalimat";
/** The promo screen's own field takes the same length (QuickPromo). */
export const PROMO_SENTENCE_MAX = 300;

export function promoHref(crmBase: string, sentence?: string | null): string {
  const text = sentence?.trim().slice(0, PROMO_SENTENCE_MAX);
  return text ? `${crmBase}/messages/promo?${PROMO_SENTENCE_PARAM}=${encodeURIComponent(text)}` : `${crmBase}/messages/promo`;
}

/** The sentence a link brought, trimmed and cut to the field's length, or null. */
export function promoSentence(searchParams: Record<string, string | string[] | undefined>): string | null {
  const value = searchParams[PROMO_SENTENCE_PARAM];
  const text = (Array.isArray(value) ? value[0] : value)?.trim().slice(0, PROMO_SENTENCE_MAX);
  return text || null;
}

/**
 * "Kirim lagi" opens the promo screen with the old promo's group picked; it never sends by itself
 * (#587 item 6, PM decision). The owner checks the count, reward and words, then taps Kirim.
 */
export const PROMO_AGAIN_PARAM = "lagi";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function promoAgainHref(crmBase: string, campaignId: string): string {
  return `${crmBase}/messages/promo?${PROMO_AGAIN_PARAM}=${encodeURIComponent(campaignId)}`;
}

/** Whether the address carries "Kirim lagi" at all, even with an id that is not one (QA R4 of #601). */
export function promoAgainGiven(searchParams: Record<string, string | string[] | undefined>): boolean {
  return searchParams[PROMO_AGAIN_PARAM] !== undefined;
}

/** The promo a "Kirim lagi" link names, or null. */
export function promoAgainId(searchParams: Record<string, string | string[] | undefined>): string | null {
  const value = searchParams[PROMO_AGAIN_PARAM];
  const id = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  return UUID.test(id) ? id : null;
}
