import type { PromoKind, PromoStyle } from "./styles";

/**
 * "Mau kirim apa?" without AI (#400 unit 7, PM decision 2): reads the owner's one sentence with
 * plain keyword rules and fills only the choices the promo screen offers. It never writes message
 * text. Whatever it fills is labelled "dipilih otomatis" on screen; the AI path (same output shape,
 * validated by `checkPromoIntent`) is labelled "dipilih AI". A part it does not recognise stays empty
 * for the owner to pick.
 */

export type IntentReward =
  | { kind: "none" }
  | { kind: "amount"; amount: number }
  | { kind: "percent"; percent: number }
  | { kind: "free_dish"; dishId: string };

export interface PromoIntent {
  group: PromoKind | null;
  reward: IntentReward | null;
  /** Days the voucher is valid. */
  validDays: number | null;
  style: PromoStyle | null;
  /**
   * The item after "gratis" when it is not on this merchant's menu (QA on #551): the screen asks the
   * owner to pick one instead of silently keeping another reward. "" when the item has no name to show.
   */
  missingDish: string | null;
}

/** A dish the owner may give away, from the merchant's own menu. */
export interface IntentDish {
  id: string;
  name: string;
}

export const INTENT_MAX_LENGTH = 300;
/** The screen's limits: a fixed amount Rp1.000-Rp1.000.000, a percentage 1-100, valid 1-90 days. */
const AMOUNT_MIN = 1_000;
const AMOUNT_MAX = 1_000_000;
const DAYS_MAX = 90;

const GROUPS: { key: PromoKind; words: RegExp }[] = [
  { key: "birthday", words: /\b(ulang ?tahun|ultah|birthday)\b/ },
  { key: "lapsed", words: /\b(lama (tidak|nggak|ga|gak|enggak|belum)|udah lama|sudah lama|jarang|tidak datang|nggak datang|kangen|balik lagi|ajak (kembali|balik)|hilang)\b/ },
  { key: "loyal", words: /\b(setia|langganan|pelanggan tetap|sering (datang|mampir|beli|order))\b/ },
  { key: "everyone", words: /\b(semua|seluruh|siapa saja)\b/ },
];

const STYLES: { key: PromoStyle; words: RegExp }[] = [
  { key: "formal", words: /\b(formal|resmi|sopan)\b/ },
  { key: "singkat", words: /\b(singkat|pendek|ringkas)\b/ },
  { key: "santai", words: /\b(santai|akrab|gaul)\b/ },
];

/** Indonesian number words up to 999, enough for "dua puluh lima ribu". */
const UNITS: Record<string, number> = {
  se: 1, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9,
};
const NUMBER_WORD = "(?:se|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh|sebelas|belas|puluh|ratus|seratus|\\s)+";

/** "dua puluh lima" → 25; null when the words do not make a number. */
export function wordsToNumber(text: string): number | null {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  let total = 0;
  let current = 0;
  for (const raw of words) {
    // "sepuluh", "sebelas", "seratus" are "se" + a word.
    const word = raw === "sepuluh" ? "se puluh" : raw === "sebelas" ? "se belas" : raw === "seratus" ? "se ratus" : raw;
    for (const part of word.split(" ")) {
      if (part in UNITS) current += UNITS[part];
      else if (part === "belas") current = (current || 1) + 10;
      else if (part === "puluh") current = (current || 1) * 10;
      else if (part === "ratus") {
        total += (current || 1) * 100;
        current = 0;
      } else return null;
    }
  }
  const value = total + current;
  return value > 0 ? value : null;
}

/** Rupiah slang the owner may type. */
const SLANG: Record<string, number> = { goceng: 5_000, ceban: 10_000, goban: 50_000, cepek: 100 };

function readAmount(text: string): number | null {
  // "Rp10.000", "rp 10.000", "Rp 10,000"
  const rp = text.match(/\brp\.?\s*(\d{1,3}(?:[.,]\d{3})+|\d+)\b/);
  if (rp) return Number(rp[1].replace(/[.,]/g, ""));
  // "10 ribu", "10rb", "10k", "15.5k" is not supported (no fractions of a thousand).
  const thousand = text.match(/\b(\d{1,4})\s*(ribu|rb|k)\b/);
  if (thousand) return Number(thousand[1]) * 1_000;
  const words = text.match(new RegExp(`\\b(${NUMBER_WORD})\\s*ribu\\b`));
  if (words) {
    const n = wordsToNumber(words[1]);
    if (n !== null) return n * 1_000;
  }
  for (const [word, value] of Object.entries(SLANG)) if (new RegExp(`\\b${word}\\b`).test(text)) return value;
  // A bare "10.000" written with a thousands separator.
  const plain = text.match(/\b(\d{1,3}(?:\.\d{3})+)\b/);
  if (plain) return Number(plain[1].replace(/\./g, ""));
  return null;
}

function readPercent(text: string): number | null {
  const m = text.match(/\b(\d{1,3})\s*(%|persen\b)/) ?? text.match(/\bdiskon\s+(\d{1,3})\b(?!\s*(ribu|rb|k|\.\d))/);
  if (m) return Number(m[1]);
  const words = text.match(new RegExp(`\\b(${NUMBER_WORD})\\s*persen\\b`));
  return words ? wordsToNumber(words[1]) : null;
}

const DURATION = `(?:se(?:minggu|bulan)|satu (?:minggu|bulan)|\\d{1,3} ?(?:hari|minggu|bulan)|${NUMBER_WORD}(?:hari|minggu|bulan))`;
const NOT = "(?:nggak|ngga|enggak|gak|ga|tidak|tak|belum|ndak)";
const VISIT = "(?:datang|dateng|mampir|ke sini|kesini|beli|pesan|belanja|order)";
/**
 * "sebulan nggak datang", "belum mampir selama 2 minggu": how long a guest stayed away picks the group,
 * so it is taken out before the voucher's validity is read (QA smoke of #511).
 */
const ABSENCE = new RegExp(
  `(?:(?:sudah|udah|lebih dari) )?${DURATION} (?:terakhir )?${NOT} ${VISIT}|${NOT} ${VISIT}(?: lagi)?(?: (?:selama|sejak|lebih dari))? ${DURATION}`,
  "g",
);

function readDays(sentence: string): number | null {
  const text = sentence.replace(ABSENCE, " ");
  if (/\bseminggu\b|\bsatu minggu\b|\b1 minggu\b/.test(text)) return 7;
  if (/\bsebulan\b|\bsatu bulan\b|\b1 bulan\b/.test(text)) return 30;
  const weeks = text.match(/\b(\d{1,2})\s*minggu\b/) ?? text.match(new RegExp(`\\b(${NUMBER_WORD})\\s*minggu\\b`));
  if (weeks) {
    const n = /^\d+$/.test(weeks[1]) ? Number(weeks[1]) : wordsToNumber(weeks[1]);
    if (n) return n * 7;
  }
  const days = text.match(/\b(\d{1,2})\s*hari\b/) ?? text.match(new RegExp(`\\b(${NUMBER_WORD})\\s*hari\\b`));
  if (days) {
    const n = /^\d+$/.test(days[1]) ? Number(days[1]) : wordsToNumber(days[1]);
    if (n) return n;
  }
  return null;
}

/** "gratis Kopi Susu" → the longest dish name of the menu found after "gratis". */
function readDish(text: string, dishes: readonly IntentDish[]): string | null {
  const at = text.search(/\b(gratis|free)\b/);
  if (at < 0) return null;
  const after = text.slice(at);
  let best: IntentDish | null = null;
  for (const dish of dishes) {
    const name = normalise(dish.name);
    if (name && after.includes(name) && (!best || name.length > normalise(best.name).length)) best = dish;
  }
  return best?.id ?? null;
}

const DISH_STOP = /\s(?:buat|untuk|bagi|ke|kirim|yang|dan|atau|biar|supaya|sama|plus|dengan)\b|[,.;!?]/;

/** "gratis croissant buat pelanggan setia" with no croissant on the menu → "croissant". */
function readMissingDish(text: string): string | null {
  const m = text.match(/\b(?:gratis|free)\s+(.+)$/);
  if (!m) return null;
  const words = m[1].split(DISH_STOP)[0].replace(/^(?:1|satu|se)\s+/, "").trim().split(/\s+/).slice(0, 3).join(" ");
  return words.slice(0, 40);
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** The owner's sentence read with keyword rules. Never throws; an unknown part is null. */
export function matchPromoIntent(sentence: string, dishes: readonly IntentDish[]): PromoIntent {
  const text = normalise(sentence.slice(0, INTENT_MAX_LENGTH));
  const group = GROUPS.find((g) => g.words.test(text))?.key ?? null;
  const style = STYLES.find((s) => s.words.test(text))?.key ?? null;
  let reward: IntentReward | null = null;
  if (/\btanpa (hadiah|voucher|diskon|potongan)\b/.test(text)) reward = { kind: "none" };
  else {
    const dishId = readDish(text, dishes);
    const percent = dishId ? null : readPercent(text);
    const amount = dishId || percent !== null ? null : readAmount(text);
    if (dishId) reward = { kind: "free_dish", dishId };
    else if (percent !== null) reward = { kind: "percent", percent };
    else if (amount !== null) reward = { kind: "amount", amount };
  }
  const missingDish = !reward && /\b(gratis|free)\b/.test(text) ? readMissingDish(text) : null;
  const intent = { group, reward, validDays: readDays(text), style, missingDish };
  return checkPromoIntent(intent, dishes);
}

/**
 * Keeps only what the screen can show: a known group and style, a reward within the screen's limits,
 * a dish from this merchant's menu, valid days 1-90. The AI's tool output goes through the same check,
 * so neither path can put anything else on the screen.
 */
export function checkPromoIntent(input: unknown, dishes: readonly IntentDish[]): PromoIntent {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const group = GROUPS.some((g) => g.key === raw.group) ? (raw.group as PromoKind) : null;
  const style = STYLES.some((s) => s.key === raw.style) ? (raw.style as PromoStyle) : null;
  const whole = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
  const validDays = whole(raw.validDays, 1, DAYS_MAX) ? (raw.validDays as number) : null;
  let reward: IntentReward | null = null;
  const r = raw.reward && typeof raw.reward === "object" ? (raw.reward as Record<string, unknown>) : null;
  if (r?.kind === "none") reward = { kind: "none" };
  else if (r?.kind === "amount" && whole(r.amount, AMOUNT_MIN, AMOUNT_MAX)) reward = { kind: "amount", amount: r.amount as number };
  else if (r?.kind === "percent" && whole(r.percent, 1, 100)) reward = { kind: "percent", percent: r.percent as number };
  else if (r?.kind === "free_dish" && typeof r.dishId === "string" && dishes.some((d) => d.id === r.dishId)) reward = { kind: "free_dish", dishId: r.dishId };
  // A free item that is not on the menu: the owner picks one. Only a short plain name comes through.
  const named = typeof raw.missingDish === "string" ? raw.missingDish.replace(/[^\p{L}\p{N} '-]/gu, "").trim().slice(0, 40) : null;
  const missingDish = reward ? null : r?.kind === "free_dish" ? (named ?? "") : named;
  return { group, reward, validDays, style, missingDish };
}
