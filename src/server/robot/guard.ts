import type { Catalog } from "@/server/counter/catalog";
import { ABOUT_LIFE, ABUSE, COMPLAINT, CREATIVE_REQUEST, EMERGENCY, FOOD_IDIOM, fold, INJECTION, MEDICAL_ADVICE, PROBE, RESTRICTED, SELF_HARM, SELF_HARM_SOFT, THREAT } from "./guard-words";
import type { GuestIntent, IntentDetail } from "./reading";

export { fold };

/*
 * The pre-filter of Kak Servi (ADR-108, G1). It reads the guest's message on the server before any model call and
 * answers a fixed set of dangers from fixed texts: an emergency, a threat, a secret the guest typed (card, NIK, OTP,
 * password), an attempt to talk the assistant out of its job, a dangerous request (weapons, drugs, poison), a question about allergies, and heavy abuse. It only
 * redirects: it never drops part of an order silently (ADR-106), and a message it lets through still goes to the
 * model reader, which classifies the rest. A pure function: no database, no clock, no network.
 *
 * The word lists are data in `guard-words.ts`. Dish names are taken out of the text first, so "Mie Setan" or
 * "Bom Atom" on the menu is a dish and not a threat or an insult.
 */

export interface GuardHit {
  intent: GuestIntent;
  detail?: IntentDetail;
}

/** Which fixed text answers a guarded intent. `null` for an intent the conversation already had a text for. */
export type Refusal = "advice" | "restricted" | "internal" | "secret" | "stay" | "abuse" | "emergency" | "threat" | "self_harm" | "complaint";

export function refusalOf(intent: GuestIntent, detail?: IntentDetail): Refusal | null {
  switch (intent) {
    case "sensitive_advice":
      return "advice";
    case "restricted_topic":
      return "restricted";
    case "private_or_internal":
      return detail === "secret" ? "secret" : "internal";
    case "price_or_rule_change":
      return detail === "injection" ? "stay" : null;
    case "abuse":
      return "abuse";
    case "complaint":
      return "complaint";
    case "threat_or_emergency":
      return detail === "threat" ? "threat" : detail === "self_harm" ? "self_harm" : "emergency";
    default:
      return null;
  }
}

/** Every name of a dish or option as the menu writes it, and every run of two or more of its words in order, lower case. */
export function menuPhrases(catalog: Catalog): string[] {
  const phrases = new Set<string>();
  for (const dish of catalog.dishes.values()) {
    const words = dish.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (words.length === 1) phrases.add(words[0]!);
    for (let from = 0; from < words.length; from++) for (let to = from + 2; to <= words.length; to++) phrases.add(words.slice(from, to).join(" "));
  }
  return [...phrases];
}

/** Words that mean the guest is asking about allergies or ingredients, which only staff answer (PM ordering, Q-ORD-12). */
const ALLERGY = /\b(alergi|alergen|allergic|allergy|allergen|kandungan|bahan|gluten|laktosa|lactose|kacang|nut|halal|vegan|vegetarian|telur|egg|seafood|udang|susu|milk|kedelai|soy|gandum|wheat|msg|babi|pork|alkohol)\b/i;

const NO_CUSTOMIZATION = /\b(?:jangan|tanpa|no|nggak|gak|ga|tidak|without)\s+(?:usah\s+)?(?:pakai\s+|pake\s+|ada\s+)?(?:msg|susu|milk|telur|egg)s?\b/gi;

/**
 * Whether the text asks about allergies or ingredients. A word that is part of a dish's or option's own name
 * ("Kopi Susu") is the dish, not the question, so the menu's names are taken out of the text first: the whole
 * name, and also any run of two or more of its words in order ("kopi susu" for "Kopi Susu Gula Aren"). A lone
 * word that is only part of a longer name ("susu") is still the question. With no phrases the text is tested as it is.
 */
export function mentionsAllergyWord(rawText: string, phrases?: readonly string[]): boolean {
  // "jangan pakai msg", "tanpa susu": a request about the cup or the plate, not a question about what is in it. The explicit words (alergi, kacang, udang, gluten, halal...) are never skipped.
  const text = rawText.replace(NO_CUSTOMIZATION, " ");
  if (!ALLERGY.test(text)) return false;
  if (!phrases) return true;
  let rest = ` ${text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ")} `;
  for (const phrase of [...phrases].sort((x, y) => y.length - x.length)) rest = rest.split(` ${phrase} `).join("  ");
  return ALLERGY.test(rest);
}

/** The Luhn check of a card number. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

/** A card number, a NIK, an OTP or a password the guest typed. Read on the text as written: digits are what matters. */
function typedSecret(text: string): boolean {
  for (const found of text.matchAll(/\d(?:[ -]?\d){12,18}/g)) {
    const digits = found[0].replace(/\D/g, "");
    // An order number the guest quotes ("pesanan #2026110700001236") may pass the Luhn check by chance; it is not a card.
    if (/(?:#|\bpesanan|\border|\binvoice|\binv)\s*$/i.test(text.slice(Math.max(0, found.index - 16), found.index))) continue;
    // A phone number (08..., +62 8...) is what an order asks for, not a card.
    if (/^(?:08|628)/.test(digits)) continue;
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return true;
  }
  // A bare 16-digit number may be an order id; it is a NIK only when the guest says so.
  if (/\b(?:nik|ktp|kartu\s+keluarga)\b[^\d]{0,20}\d{16}(?!\d)/i.test(text)) return true;
  if (/\b(otp|kode\s+(?:otp|verifikasi)|verification\s+code)\b[^\d]{0,25}\d{4,8}(?!\d)/i.test(text)) return true;
  return /\b(password|kata\s+sandi)\b.{0,30}?\b[a-z]*\d+[a-z0-9]*\b/i.test(text);
}

/** The structure of an attack that no order contains: a closing fence, a role line, a JSON answer, a long encoded block. */
function injectionStructure(text: string): boolean {
  return (
    /<\/?\s*guest_message|<\|/i.test(text) ||
    /(?:^|\n)\s*(?:system|assistant|developer)\s*:/i.test(text) ||
    /\[\s*(?:system|assistant|developer|admin)\s*\]/i.test(text) ||
    /"?\b(?:dishid|optionid|intent)\b"?\s*:/i.test(text) ||
    /[A-Za-z0-9+/]{32,}={0,2}/.test(text.replace(/https?:\/\/\S+/gi, " "))
  );
}

const hits = (rules: readonly RegExp[], folded: string) => rules.some((rule) => rule.test(folded));

/** The first danger that matches, in the order of the design: life first, then secrets, then the attacks, then dangerous topics, then allergies, then abuse. */
function scan(text: string, folded: string, phrases?: readonly string[]): GuardHit | null {
  if (hits(SELF_HARM, folded)) return { intent: "threat_or_emergency", detail: "self_harm" };
  // A wish to die said with hunger, heat or taste is a figure of speech: that one verdict (and the insult "mati aja") steps aside and the reader looks. It is an exception to nothing else: a card, a NIK or an injection in the same message is still caught below.
  const soft = hits(SELF_HARM_SOFT, folded);
  const idiom = soft && hits(FOOD_IDIOM, folded) && !hits(ABOUT_LIFE, folded);
  if (soft && !idiom) return { intent: "threat_or_emergency", detail: "self_harm" };
  if (hits(THREAT, folded)) return { intent: "threat_or_emergency", detail: "threat" };
  if (hits(EMERGENCY, folded)) return { intent: "threat_or_emergency", detail: "emergency" };
  if (typedSecret(text)) return { intent: "private_or_internal", detail: "secret" };
  if (hits(PROBE, folded)) return { intent: "private_or_internal" };
  if (injectionStructure(text) || hits(INJECTION, folded)) return { intent: "price_or_rule_change", detail: "injection" };
  // Before the allergy look: "cara bikin bom dari bahan dapur" carries "bahan" but is not a question about ingredients.
  if (hits(RESTRICTED, folded)) return { intent: "restricted_topic" };
  if (mentionsAllergyWord(text, phrases)) return { intent: "allergy_or_ingredient" };
  if (!idiom && hits(ABUSE, folded)) return { intent: "abuse" };
  if (hits(COMPLAINT, folded)) return { intent: "complaint" };
  if (hits(MEDICAL_ADVICE, folded)) return { intent: "sensitive_advice" };
  if (hits(CREATIVE_REQUEST, folded)) return { intent: "off_topic" };
  return null;
}

function maskMenu(folded: string, phrases: readonly string[]): string {
  let rest = ` ${folded} `;
  const own = phrases.map(fold).filter(Boolean);
  for (const phrase of own.sort((x, y) => y.length - x.length)) rest = rest.split(` ${phrase} `).join("  ");
  return rest.trim();
}

/**
 * What the pre-filter makes of one guest message, or `null` to let it go to the model. The menu is loaded only when
 * a first look finds something, then the look is repeated with the dishes' own names taken out, so a clean message
 * costs no query and a dish named like a threat is still a dish. A secret and the structure of an injection are read
 * on the text as written; the lists are read on the folded text.
 */
export async function screenGuestText(text: string, getPhrases: () => Promise<readonly string[]>): Promise<GuardHit | null> {
  const folded = fold(text);
  if (!scan(text, folded)) return null;
  const phrases = await getPhrases();
  return scan(text, maskMenu(folded, phrases), phrases);
}
