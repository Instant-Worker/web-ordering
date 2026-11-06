/** Form input rules for the Servana Studio menu. Pure functions, so they are tested without a database. */

import { AA_TEXT } from "@/lib/brand/palette";
import { buttonColors, formatRatio } from "@/lib/counter/button-color";
import { PRICE_MAX_RUPIAH, PRICE_TOO_HIGH } from "@/lib/menu/price-input";
import { GUEST_OPTION_QTY_MAX } from "@/lib/ordering/guest-order";

export const NAME_MAX_LENGTH = 120;
export const DESCRIPTION_MAX_LENGTH = 1000;
export const CODE_MAX_LENGTH = 64;
export { PRICE_MAX_RUPIAH };
export const MAX_SELECT_LIMIT = 50;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = <T>(error: string): Parsed<T> => ({ ok: false, error });

/**
 * Reads an integer rupiah amount as staff type it: "25000", "25.000" or "Rp 25.000".
 * A comma or a dot that is not a thousands separator is refused, so "25,5" never becomes 255.
 */
export function parseRupiah(input: string, { allowNegative = false } = {}): Parsed<number> {
  const trimmed = input.replace(/^\s*rp\.?\s*/i, "").replace(/\s+/g, "");
  if (trimmed === "") return fail("Isi harga.");
  const match = /^(-?)(\d{1,3}(?:\.\d{3})+|\d+)$/.exec(trimmed);
  if (!match) return fail("Harga harus angka rupiah bulat, misalnya 25000 atau 25.000.");
  const value = Number(match[2].replaceAll(".", "")) * (match[1] ? -1 : 1);
  if (!Number.isSafeInteger(value) || Math.abs(value) > PRICE_MAX_RUPIAH) {
    return fail(PRICE_TOO_HIGH);
  }
  if (value < 0 && !allowNegative) return fail("Harga tidak boleh negatif.");
  return ok(value === 0 ? 0 : value);
}

/** The lowest and highest price a cashier may type for an open-price dish. */
export function parseOpenPriceRange(minInput: string, maxInput: string): Parsed<{ min: number; max: number }> {
  if (minInput.trim() === "") return fail("Isi harga terendah.");
  if (maxInput.trim() === "") return fail("Isi harga tertinggi.");
  const min = parseRupiah(minInput);
  if (!min.ok) return fail(`Harga terendah: ${min.error}`);
  const max = parseRupiah(maxInput);
  if (!max.ok) return fail(`Harga tertinggi: ${max.error}`);
  if (max.value === 0) return fail("Harga tertinggi harus lebih dari 0.");
  if (min.value > max.value) return fail("Harga terendah tidak boleh lebih besar dari harga tertinggi.");
  return ok({ min: min.value, max: max.value });
}

/** A dish's button colour on Counter: empty for the default, else a hex colour its text can be read on. */
export function parseCounterColor(input: string): Parsed<string | null> {
  if (input.trim() === "") return ok(null);
  const colors = buttonColors(input);
  if (!colors) return fail("Warna tombol harus kode warna, misalnya #b44e2b.");
  if (!colors.readable) {
    return fail(
      `Tulisan di atas warna ${colors.background} sulit dibaca (kontras ${formatRatio(colors.ratio)}, minimal ${formatRatio(AA_TEXT)}). Pilih warna yang lebih terang atau lebih gelap.`,
    );
  }
  return ok(colors.background);
}

export function parseName(input: string, label = "Nama"): Parsed<string> {
  const value = input.trim().replace(/\s+/g, " ");
  if (!value) return fail(`${label} wajib diisi.`);
  if (value.length > NAME_MAX_LENGTH) return fail(`${label} maksimal ${NAME_MAX_LENGTH} karakter.`);
  return ok(value);
}

/** An optional name, such as a dish's English name: the same rules as a name, and empty means none. */
export function parseOptionalName(input: string, label: string): Parsed<string | null> {
  if (!input.trim()) return ok(null);
  return parseName(input, label);
}

export function parseOptionalText(input: string, max: number, label: string): Parsed<string | null> {
  const value = input.trim();
  if (!value) return ok(null);
  if (value.length > max) return fail(`${label} maksimal ${max} karakter.`);
  return ok(value);
}

/** The hidden field that carries the English text a Studio form showed when it was rendered. */
export const shownFieldName = (name: string) => `${name}Shown`;

/**
 * Reads an optional English field from a Studio form (ADR-042), with explicit keep and clear rules:
 * - the field is absent: undefined, the service keeps what is saved;
 * - the field equals what the form showed (its `<name>Shown` hidden field): undefined, so saving a form
 *   without touching the field never overwrites a value saved since, or the shared dish of an option;
 * - otherwise the typed value, where an emptied field is null and clears the English text.
 * `max` reads it as a description (trimmed, up to `max`); without it, as a name.
 */
export function readEnglishField(
  form: FormData,
  name: string,
  label: string,
  max?: number,
): Parsed<string | null | undefined> {
  const submitted = form.get(name);
  if (submitted === null) return ok(undefined);
  const parse = (value: string) => (max === undefined ? parseOptionalName(value, label) : parseOptionalText(value, max, label));
  const parsed = parse(String(submitted));
  if (!parsed.ok) return parsed;
  const shown = form.get(shownFieldName(name));
  if (shown !== null) {
    // What the form showed came from the database, so it normally parses; a tampered value just counts as changed.
    const before = parse(String(shown));
    if (before.ok && before.value === parsed.value) return ok(undefined);
  }
  return ok(parsed.value);
}

/** SKU/PLU: letters, digits, dash, underscore and dot. Empty means none. */
export function parseCode(input: string, label: string): Parsed<string | null> {
  const value = input.trim();
  if (!value) return ok(null);
  if (value.length > CODE_MAX_LENGTH) return fail(`${label} maksimal ${CODE_MAX_LENGTH} karakter.`);
  if (!/^[A-Za-z0-9._-]+$/.test(value)) return fail(`${label} hanya boleh huruf, angka, titik, strip, dan garis bawah.`);
  return ok(value);
}

function parseCount(input: string): number | null {
  const value = input.trim();
  if (!/^\d{1,3}$/.test(value)) return null;
  return Number(value);
}

/** How many options a guest must and may pick from one customization group. */
export function parseSelectionRange(minInput: string, maxInput: string): Parsed<{ min: number; max: number }> {
  const min = parseCount(minInput);
  const max = parseCount(maxInput);
  if (min === null) return fail("Minimal pilihan harus angka 0 atau lebih.");
  if (max === null || max < 1) return fail("Maksimal pilihan harus angka 1 atau lebih.");
  if (max > MAX_SELECT_LIMIT) return fail(`Maksimal pilihan paling banyak ${MAX_SELECT_LIMIT}.`);
  if (min > max) return fail("Minimal pilihan tidak boleh lebih besar dari maksimal.");
  return ok({ min, max });
}

/** Max quantity of one option in a group (for example "Extra shot" up to 3). */
export function parseMaxQty(input: string): Parsed<number> {
  const value = parseCount(input.trim() === "" ? "1" : input);
  // A guest takes an option at most GUEST_OPTION_QTY_MAX times (PM C2.3), so a larger number would be saved and never offered.
  if (value === null || value < 1 || value > GUEST_OPTION_QTY_MAX) return fail(`Jumlah maksimal per pilihan harus 1 sampai ${GUEST_OPTION_QTY_MAX}.`);
  return ok(value);
}

/**
 * Moves one id up or down in an ordered list and returns the new order.
 * Unknown ids and moves past either end return the list unchanged.
 */
export function moveInOrder(ids: readonly string[], id: string, direction: "up" | "down"): string[] {
  const next = [...ids];
  const from = next.indexOf(id);
  const to = direction === "up" ? from - 1 : from + 1;
  if (from === -1 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids come back from hidden form fields and URLs, so they are checked before they reach a query. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
