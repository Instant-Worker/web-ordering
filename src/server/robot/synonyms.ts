import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { Catalog } from "@/server/counter/catalog";
import { wordsOf } from "@/server/ai/order-words";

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
  const words = wordsOf(text);
  const out: string[] = [];
  // One pass: a word that came from a swap is never read as a synonym again.
  for (let i = 0; i < words.length; ) {
    const hit = usable.find(({ own }) => own.every((word, k) => words[i + k] === word));
    if (hit) {
      out.push(...hit.name);
      i += hit.own.length;
    } else out.push(words[i++]!);
  }
  return out.join(" ");
}
