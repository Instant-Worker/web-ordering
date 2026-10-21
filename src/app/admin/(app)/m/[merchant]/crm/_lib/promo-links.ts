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
