/**
 * A menu read from a photo or PDF, before the owner approves it. The AI returns this shape and
 * the review screen edits it; `parseMenuDraft` checks it at both boundaries.
 */
import { NAME_MAX_LENGTH, PRICE_MAX_RUPIAH } from "./validation";

export interface DraftOption {
  name: string;
  /** Extra price in rupiah, or null when the menu shows none. */
  priceDelta: number | null;
}

export interface DraftGroup {
  name: string;
  minSelect: number;
  maxSelect: number;
  options: DraftOption[];
}

export interface DraftDish {
  category: string | null;
  name: string;
  /** Only text printed on the menu. The AI does not write descriptions at this step. */
  description: string | null;
  /** Price in rupiah as printed, or null when the menu shows none. Never guessed. */
  price: number | null;
  groups: DraftGroup[];
}

export interface MenuDraft {
  dishes: DraftDish[];
}

export const DRAFT_MAX_DISHES = 300;
const MAX_GROUPS = 10;
const MAX_OPTIONS = 30;
const DESCRIPTION_MAX = 500;

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed ? trimmed.slice(0, max) : null;
}

/** Whole rupiah within range; anything else (fractions, strings, negatives where not allowed) is "unknown". */
function rupiah(value: unknown, allowNegative: boolean): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (Math.abs(value) > PRICE_MAX_RUPIAH) return null;
  if (value < 0 && !allowNegative) return null;
  return value;
}

function count(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function parseGroup(raw: unknown): DraftGroup | null {
  if (!isRecord(raw)) return null;
  const name = text(raw.name, NAME_MAX_LENGTH);
  if (!name || !Array.isArray(raw.options)) return null;
  const options: DraftOption[] = [];
  const seen = new Set<string>();
  for (const option of raw.options.slice(0, MAX_OPTIONS)) {
    if (!isRecord(option)) continue;
    const optionName = text(option.name, NAME_MAX_LENGTH);
    if (!optionName || seen.has(optionName.toLowerCase())) continue;
    seen.add(optionName.toLowerCase());
    options.push({ name: optionName, priceDelta: rupiah(option.priceDelta, true) });
  }
  if (options.length === 0) return null;
  const maxSelect = count(raw.maxSelect, 1, 1, options.length);
  const minSelect = count(raw.minSelect, 0, 0, maxSelect);
  return { name, minSelect, maxSelect, options };
}

/** Accepts untrusted input (AI output or a posted form) and returns a clean draft, dropping what cannot be used. */
export function parseMenuDraft(raw: unknown): Result<MenuDraft> {
  if (!isRecord(raw) || !Array.isArray(raw.dishes)) return { ok: false, error: "Format menu tidak dikenali." };
  if (raw.dishes.length > DRAFT_MAX_DISHES) {
    return { ok: false, error: `Menu terlalu panjang. Maksimal ${DRAFT_MAX_DISHES} dish sekali import.` };
  }
  const dishes: DraftDish[] = [];
  for (const item of raw.dishes) {
    if (!isRecord(item)) continue;
    const name = text(item.name, NAME_MAX_LENGTH);
    if (!name) continue;
    const groups = Array.isArray(item.groups)
      ? item.groups.slice(0, MAX_GROUPS).map(parseGroup).filter((g): g is DraftGroup => g !== null)
      : [];
    dishes.push({
      category: text(item.category, NAME_MAX_LENGTH),
      name,
      description: text(item.description, DESCRIPTION_MAX),
      price: rupiah(item.price, false),
      groups,
    });
  }
  return { ok: true, value: { dishes } };
}
