import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { normalizeSynonym } from "@/server/robot/synonyms";
import { MenuError, audit, type Actor } from "./service";

/*
 * The other names a merchant gives a dish ("nasgor" for Nasi Goreng), set in Servana Studio (ROB-11, #1108). Kak Servi swaps
 * them for the dish name on the server (`applySynonyms`). Every query is scoped by merchant. One word cannot point at two dishes
 * and cannot be the name of another dish: the swap would be a guess.
 */
export const MAX_SYNONYMS = 8;
const SYNONYM_MIN = 2;
const SYNONYM_MAX = 40;

export interface ParsedSynonym {
  synonym: string;
  norm: string;
}

/** The names typed in the field, separated by commas or new lines. Empty entries and repeats (same words, any case) are dropped. */
export function parseSynonyms(raw: string): ParsedSynonym[] {
  const seen = new Set<string>();
  const out: ParsedSynonym[] = [];
  for (const piece of raw.split(/[,\n;]/)) {
    const synonym = piece.trim().replace(/\s+/g, " ");
    if (!synonym) continue;
    const norm = normalizeSynonym(synonym);
    if (norm.length < SYNONYM_MIN || synonym.length > SYNONYM_MAX || norm.length > SYNONYM_MAX) {
      throw new MenuError(`"${synonym.slice(0, 50)}" harus berisi 2 sampai ${SYNONYM_MAX} huruf atau angka. Pendekkan atau ganti nama itu.`);
    }
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push({ synonym, norm });
  }
  if (out.length > MAX_SYNONYMS) throw new MenuError(`Satu menu paling banyak ${MAX_SYNONYMS} nama lain; sekarang ${out.length}. Hapus ${out.length - MAX_SYNONYMS} yang jarang dipakai tamu.`);
  return out;
}

/** The names saved for a dish, oldest first. */
export async function listDishSynonyms(db: Kysely<DB>, merchantId: string, dishId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("dish_synonyms")
    .select("synonym")
    .where("merchant_id", "=", merchantId)
    .where("dish_id", "=", dishId)
    .orderBy("created_at")
    .orderBy("id")
    .execute();
  return rows.map((row) => row.synonym);
}

/** Replace the dish's other names with these. */
export async function saveDishSynonyms(db: Kysely<DB>, actor: Actor, dishId: string, raw: string): Promise<void> {
  const parsed = parseSynonyms(raw);
  try {
    await db.transaction().execute(async (trx) => {
      const dish = await trx
        .selectFrom("dishes")
        .select(["name", "kind"])
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", dishId)
        .where("deleted_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!dish) throw new MenuError("Item menu tidak ditemukan.");
      if (dish.kind !== "item") throw new MenuError("Nama lain hanya untuk menu sendiri, bukan untuk pilihan di menu lain.");
      if (parsed.length) {
        const norms = parsed.map((p) => p.norm);
        const ownName = normalizeSynonym(dish.name);
        const same = parsed.find((p) => p.norm === ownName);
        if (same) throw new MenuError(`"${same.synonym}" sudah nama menu ini. Isi nama lain yang dipakai tamu, misalnya singkatannya.`);
        const names = await trx.selectFrom("dishes").select(["id", "name"]).where("merchant_id", "=", actor.merchantId).where("deleted_at", "is", null).where("id", "<>", dishId).execute();
        const clash = names.find((other) => norms.includes(normalizeSynonym(other.name)));
        if (clash) throw new MenuError(`"${clash.name}" sudah nama menu lain. Pilih kata lain supaya tamu tidak salah dapat menu.`);
        const taken = await trx
          .selectFrom("dish_synonyms as s")
          .innerJoin("dishes as d", "d.id", "s.dish_id")
          .select(["s.synonym", "d.name"])
          .where("s.merchant_id", "=", actor.merchantId)
          .where("s.dish_id", "<>", dishId)
          .where("s.synonym_norm", "in", norms)
          .executeTakeFirst();
        if (taken) throw new MenuError(`"${taken.synonym}" sudah dipakai menu ${taken.name}. Satu kata hanya boleh untuk satu menu; hapus di sana dulu atau pilih kata lain.`);
      }
      const before = await trx.selectFrom("dish_synonyms").select("synonym").where("merchant_id", "=", actor.merchantId).where("dish_id", "=", dishId).orderBy("created_at").execute();
      await trx.deleteFrom("dish_synonyms").where("merchant_id", "=", actor.merchantId).where("dish_id", "=", dishId).execute();
      if (parsed.length) {
        // One statement gives every row the same now(), and the id that breaks the tie is random: a millisecond apart keeps the order the merchant typed.
        const start = Date.now();
        await trx
          .insertInto("dish_synonyms")
          .values(parsed.map((p, index) => ({ merchant_id: actor.merchantId, dish_id: dishId, synonym: p.synonym, synonym_norm: p.norm, created_at: new Date(start + index) })))
          .execute();
      }
      await audit(trx, actor, "dish_synonyms", dishId, before.map((row) => row.synonym), parsed.map((p) => p.synonym));
    });
  } catch (error) {
    // Two saves at once for different dishes can both pass the check above; the unique key decides.
    if (typeof error === "object" && error !== null && (error as { code?: string }).code === "23505") {
      throw new MenuError("Salah satu nama itu baru saja dipakai menu lain. Muat ulang halaman dan pilih kata lain.");
    }
    throw error;
  }
}
