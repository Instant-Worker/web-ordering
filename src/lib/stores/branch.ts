/**
 * What the one-screen "Cabang baru" form fills in by itself (ADR-059): the store code and the time
 * zone. Pure, so the Studio form shows the same values the server will save.
 */

const CODE_MAX = 12;

const words = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);

/**
 * A store code from the store's name: the words that are not the merchant's name ("Nostro Cafe
 * Kemang" for "Nostro Cafe" → KEMANG), at most 12 characters, with -2, -3… when already taken.
 */
export function branchCode(name: string, merchantName: string, taken: Iterable<string>): string {
  const merchantWords = new Set(words(merchantName));
  const all = words(name);
  const own = all.filter((word) => !merchantWords.has(word));
  const base = ((own.length ? own : all).join("").slice(0, CODE_MAX) || "CABANG").replace(/^-+|-+$/g, "");
  const used = new Set([...taken].map((code) => code.toUpperCase()));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const code = `${base.slice(0, CODE_MAX - suffix.length)}${suffix}`;
    if (!used.has(code)) return code;
  }
}

export const TIMEZONE_NAMES: Record<string, string> = {
  "Asia/Jakarta": "WIB",
  "Asia/Makassar": "WITA",
  "Asia/Jayapura": "WIT",
};

// Provinces and main cities outside WIB. A word list, not a geocoder (assumption until one is chosen);
// staff can change the zone on the store's Info tab.
const WITA = [
  "bali", "denpasar", "badung", "gianyar", "ubud", "kuta", "nusa tenggara", "ntb", "ntt", "mataram", "lombok", "kupang", "labuan bajo",
  "sulawesi", "makassar", "manado", "palu", "kendari", "gorontalo", "mamuju",
  "kalimantan timur", "kalimantan selatan", "kalimantan utara", "kaltim", "kalsel", "kaltara", "balikpapan", "samarinda", "banjarmasin",
  "banjarbaru", "tarakan", "bontang",
];
const WIT = ["papua", "jayapura", "sorong", "merauke", "manokwari", "timika", "maluku", "ambon", "ternate", "tual"];

const mentions = (text: string, names: readonly string[]) => names.some((name) => new RegExp(`(^|[^a-z])${name}([^a-z]|$)`).test(text));

/**
 * The zone of an Indonesian address by its province or city name, else `fallback`. Street names carry
 * island names ("Jl. Bali 8, Bandung", "Jl. Sulawesi 12, Jakarta Pusat") and must not move a WIB store
 * (review of #202), so only the last two comma-separated parts after the first are read, where the
 * city and province go, leaving out a part that is only a postcode or "Indonesia". An address without a
 * comma is read whole.
 */
export function timezoneFromAddress(address: string, fallback = "Asia/Jakarta"): string {
  const parts = address.toLowerCase().split(",").map((part) => part.trim()).filter(Boolean);
  // A pasted Maps address ends in ", 80226, Indonesia": those parts name no zone, so they are skipped.
  const tail = parts.slice(1).filter((part) => part !== "indonesia" && !/^\d{4,6}$/.test(part));
  // Never back to the street part: an address of a street and a postcode keeps the fallback.
  const text = (parts.length > 1 ? tail : parts).slice(-2).join(",");
  if (mentions(text, WIT)) return "Asia/Jayapura";
  if (mentions(text, WITA)) return "Asia/Makassar";
  return fallback;
}

/** Tables made at once, on the new-store form and by "Tambah meja" (`TABLES_PER_ADD_MAX` is this number). */
export const TABLES_ON_CREATE_MAX = 100;
