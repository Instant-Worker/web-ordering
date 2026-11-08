import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { Catalog } from "@/server/counter/catalog";
import { PART_SPLIT, wordsOf } from "@/server/ai/order-words";

/*
 * Synonyms the merchant gave a dish (ROB-11, #1108). The swap runs on the server before the reader, from the menu in
 * the database: the model never guesses that "nasgor" is Nasi Goreng, and a synonym can only point at a dish that is
 * on the menu now. The reader then reads the dish's own name, so every later check (ADR-106) sees real words.
 */

/** The synonym as it is stored and compared: the words `wordsOf` reads, single spaces. */
export const normalizeSynonym = (synonym: string): string => wordsOf(synonym).join(" ");

export interface DishSynonym {
  dishId: string;
  synonymNorm: string;
}

/** The merchant's synonyms. Scoped by merchant; whether the dish is sold at the guest's branch is decided by `applySynonyms` against that branch's catalog. */
export async function loadSynonyms(db: Kysely<DB>, merchantId: string): Promise<DishSynonym[]> {
  const rows = await db.selectFrom("dish_synonyms").select(["dish_id", "synonym_norm"]).where("merchant_id", "=", merchantId).execute();
  return rows.map((row) => ({ dishId: row.dish_id, synonymNorm: row.synonym_norm }));
}

/** The text with each whole-word synonym replaced by the name of its dish, when that dish is orderable in the catalog. The longest synonym is tried first. With nothing to swap the text is returned as written. */
export function applySynonyms(text: string, synonyms: readonly DishSynonym[], catalog: Catalog): string {
  const usable = synonyms
    .flatMap((synonym) => {
      const dish = catalog.dishes.get(synonym.dishId);
      return synonym.synonymNorm && dish && dish.kind === "item" && dish.isActive && !dish.notSoldHere ? [{ own: synonym.synonymNorm.split(" "), name: wordsOf(dish.name) }] : [];
    })
    .sort((a, b) => b.own.join(" ").length - a.own.join(" ").length);
  if (usable.length === 0) return text;
  // Split on the same separators the reader's leftover check uses (`uncoveredParts`) and keep them, so an item the reader cannot place is still its own part and gets asked about.
  const pieces = text.split(new RegExp(`(${PART_SPLIT.source})`, PART_SPLIT.flags));
  return pieces.map((piece, index) => (index % 2 === 1 ? piece : swapWords(piece, usable))).join("");
}

/** One part of the text with its synonyms swapped. A part without a synonym is returned as written. */
function swapWords(part: string, usable: readonly { own: string[]; name: string[] }[]): string {
  const words = wordsOf(part);
  const hitAt = (i: number) => usable.find(({ own }) => own.every((word, k) => words[i + k] === word));
  if (!words.some((_, i) => hitAt(i))) return part;
  const out: string[] = [];
  // One pass: a word that came from a swap is never read as a synonym again.
  for (let i = 0; i < words.length; ) {
    const hit = hitAt(i);
    if (hit && hit.name.every((word, k) => words[i + k] === word)) {
      // The guest already wrote the whole name ("es teh manis" for the synonym "es teh"): keep it, so no word is doubled.
      out.push(...hit.name);
      i += hit.name.length;
    } else if (hit) {
      out.push(...hit.name);
      i += hit.own.length;
    } else out.push(words[i++]!);
  }
  return `${/^\s*/.exec(part)![0]}${out.join(" ")}${/\s*$/.exec(part)![0]}`;
}
