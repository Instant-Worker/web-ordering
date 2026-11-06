import type { Catalog } from "@/server/counter/catalog";

/*
 * The checks the server runs on the order reader's answer against the guest's own words (ADR-106). The model may
 * be wrong, so nothing it says is trusted without text behind it: a dish, an option or an item it could not
 * place must point at words the guest wrote. Matching is by word, tolerant of a typo, and deliberately small.
 */

const NUMBER_WORDS = new Set(["satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan", "sepuluh", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]);
const FILLER = new Set(
  "pesan pesen mau minta tolong dong yaa kak kakak halo hai hello boleh bisa saya aku porsi buah gelas order please want would like thanks thank you makasih terima kasih dan and sama plus yang nya aja saja deh untuk buat with for the jangan tanpa pake pakai lagi juga ini itu atas nama".split(" "),
);

/** The words of a text: lower case, no accents, letters and digits only. */
export const wordsOf = (text: string): string[] =>
  text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** The words that carry a meaning: no numbers, number words, fillers or words of one or two letters. */
export const contentWords = (text: string): string[] => wordsOf(text).filter((word) => word.length >= 3 && !/^\d+$/.test(word) && !NUMBER_WORDS.has(word) && !FILLER.has(word));

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Two words are the same word: equal, one the start of the other, or a typo apart (words of three letters must be equal). */
export function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  return a.startsWith(b) || b.startsWith(a) || distance(a, b) <= (Math.max(a.length, b.length) >= 7 ? 2 : 1);
}

/** Whether the quote is words the guest wrote, in order. */
export function quotedIn(quote: string, text: string): boolean {
  const words = wordsOf(quote);
  return words.length > 0 && ` ${wordsOf(text).join(" ")} `.includes(` ${words.join(" ")} `);
}

const orderable = (catalog: Catalog) => [...catalog.dishes.values()].filter((dish) => dish.kind === "item" && dish.isActive && !dish.notSoldHere);

/** Whether any word of the text is a word of an orderable dish's name. */
export function mentionsMenu(text: string, catalog: Catalog): boolean {
  const mine = contentWords(text);
  return orderable(catalog).some((dish) => contentWords(dish.name).some((word) => mine.some((own) => near(own, word))));
}

/** Whether the guest's quote names this dish. */
export const namesDish = (quote: string, dishName: string): boolean => {
  const theirs = contentWords(dishName);
  return contentWords(quote).some((word) => theirs.some((own) => near(word, own)));
};

/**
 * Whether the quote also fits another dish and says less than this dish's whole name ("cappuccino" with a hot and
 * an iced one on the menu): the model must not choose between them for the guest.
 */
export function isAmbiguous(quote: string, dishId: string, catalog: Catalog): boolean {
  const said = contentWords(quote);
  const dish = catalog.dishes.get(dishId);
  if (!dish || said.length === 0) return false;
  const fits = (name: string) => said.every((word) => contentWords(name).some((own) => near(word, own)));
  if (contentWords(dish.name).every((own) => said.some((word) => near(word, own)))) return false;
  return orderable(catalog).some((other) => other.id !== dishId && fits(other.name));
}

/**
 * The parts of the guest's message (split at commas, new lines, "dan", "&" and the like) that carry a meaning and
 * that none of the model's quotes, notes or unmatched items touches: something the guest asked for and the model
 * dropped without a word. Each is returned as the guest wrote it.
 */
export function uncoveredParts(text: string, covered: readonly string[]): string[] {
  const known = covered.flatMap(contentWords);
  return text
    .split(/[,;\n+&]|\b(?:dan|and|sama|plus|serta|lalu)\b/i)
    .map((part) => part.trim())
    .filter((part) => {
      const mine = contentWords(part);
      return mine.length > 0 && !mine.some((word) => known.some((own) => near(word, own)));
    })
    .map((part) => part.slice(0, 60));
}
