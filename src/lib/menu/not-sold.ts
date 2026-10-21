/**
 * The item editor's per-branch section, by kind: a choice item has no price there. The quick add
 * sentence names it word for word (PM on #533), so both read from here.
 */
export const STORE_PRICES_HEADING = {
  item: "Harga dan ketersediaan per cabang",
  modifier: "Ketersediaan per cabang",
} as const;

/** The status Studio shows for a branch that does not sell an item at all (#421), apart from "Habis". */
export const NOT_SOLD_HERE = "Tidak dijual di cabang ini";

/**
 * After a quick add (#522 point 4, PM option b): the branches that do not sell the new item, as they
 * were when it was added. A branch added later sells the whole menu, so the sentence names branches
 * rather than saying "the other branches". Null when every branch sells it.
 */
export function notSoldSentence(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} cabang lain`] : [...names];
  const list = shown.length === 1 ? shown[0] : shown.length === 2 ? `${shown[0]} dan ${shown[1]}` : `${shown.slice(0, -1).join(", ")}, dan ${shown.at(-1)}`;
  // Quick add makes items, so the item heading.
  return `Belum dijual di ${list}. Nyalakan per cabang di editor item, bagian ${STORE_PRICES_HEADING.item}.`;
}

/**
 * One branch's line in the item editor's stock list: the count, or that the branch does not sell the
 * item (Hermes on #533), so a branch that does not sell it never reads "0 tersisa".
 */
export function stockLine(state: string, qtyOnHand: number): string {
  return state === "not_sold" ? NOT_SOLD_HERE : `${qtyOnHand.toLocaleString("id-ID")} tersisa`;
}

/** After "Jual di cabang ini" when the branch's POS menu push could not be queued (#552). */
export const SELL_PUSH_FAILED = "Item sudah dijual di cabang ini, tetapi menu POS belum terkirim. Kirim ulang dari halaman cabang.";

/** The item editor's query that shows SELL_PUSH_FAILED once, after the redirect from the action. */
export const SELL_PUSH_FAILED_PARAM = "pos=belum-terkirim";
