/*
 * The kind of picture a category shows when its dishes have no photo (ORD2-15b). One optional choice per
 * category in Studio, "umum" unless the merchant picks one; it is never guessed from the category name.
 * The values are the names of the design files (`dish-<kind>.svg`) and of the database CHECK in migration 0143.
 */

export const ART_KINDS = ["umum", "makanan", "minuman_panas", "minuman_dingin", "pastry", "paket", "burger", "dessert", "mangkuk", "snack"] as const;
export type ArtKind = (typeof ART_KINDS)[number];

const DEFAULT_ART_KIND: ArtKind = "umum";

/** Studio's labels for the choice. */
export const ART_KIND_LABELS: Record<ArtKind, string> = {
  umum: "Umum",
  makanan: "Makanan",
  minuman_panas: "Minuman panas",
  minuman_dingin: "Minuman dingin",
  pastry: "Kue dan roti",
  paket: "Paket",
  burger: "Burger",
  dessert: "Dessert",
  mangkuk: "Mangkuk",
  snack: "Camilan",
};

export function isArtKind(value: unknown): value is ArtKind {
  return typeof value === "string" && (ART_KINDS as readonly string[]).includes(value);
}

/** A kind read from the database; the CHECK keeps it in the list, so an unknown value is only a stale row. */
export function toArtKind(value: string): ArtKind {
  return isArtKind(value) ? value : DEFAULT_ART_KIND;
}

/** The kind a form field sends: an empty field is the default; anything outside the list is refused. */
export function parseArtKind(value: unknown): { ok: true; value: ArtKind } | { ok: false; error: string } {
  if (value === undefined || value === null || value === "") return { ok: true, value: DEFAULT_ART_KIND };
  if (isArtKind(value)) return { ok: true, value };
  return { ok: false, error: "Jenis gambar contoh tidak dikenal. Pilih dari daftar." };
}

/** The pictures for a customization option without a photo (`opsi-<kind>.svg`). */
export const OPTION_ART_KINDS = ["umum", "topping", "ukuran", "level", "tambahan"] as const;
export type OptionArtKind = (typeof OPTION_ART_KINDS)[number];

/**
 * The option picture for the category of the option's dish. An option whose dish is in no category, or in
 * one left on "umum", shows the plain one. "level" (spice) has no category kind that points to it yet.
 */
export const OPTION_ART_BY_KIND: Record<ArtKind, OptionArtKind> = {
  umum: "umum",
  makanan: "topping",
  pastry: "topping",
  minuman_panas: "ukuran",
  minuman_dingin: "ukuran",
  paket: "tambahan",
  burger: "topping",
  dessert: "topping",
  mangkuk: "topping",
  snack: "topping",
};

export function optionArtOf(kind: ArtKind | undefined): OptionArtKind {
  return kind ? OPTION_ART_BY_KIND[kind] : "umum";
}

/**
 * The kind among the categories of one dish (given in menu order): the first that is not "umum", else "umum".
 * A dish in two categories takes the one the merchant tuned.
 */
export function artKindOfCategories(kinds: readonly ArtKind[]): ArtKind {
  return kinds.find((kind) => kind !== DEFAULT_ART_KIND) ?? DEFAULT_ART_KIND;
}
