/** Checks the dish helpers' AI output before it reaches a form. */
import { MAX_SELECT_LIMIT, NAME_MAX_LENGTH } from "./validation";

export const AI_DESCRIPTION_MAX = 300;

/**
 * Words the AI must not put in a merchant's mouth. A draft containing one is refused rather than
 * edited, because the owner may not notice a single inserted claim.
 */
const UNVERIFIED_CLAIMS = /\b(halal|terlaris|best ?seller|favorit|favourite|favorite|alergi|allergen|sehat|premium|homemade|no\.? ?1|nomor satu)\b/i;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseDescription(raw: unknown): Parsed<string> {
  const text =
    typeof raw === "object" && raw !== null && typeof (raw as { description?: unknown }).description === "string"
      ? (raw as { description: string }).description.trim().replace(/\s+/g, " ")
      : "";
  if (!text) return { ok: false, error: "AI tidak memberi deskripsi. Coba lagi." };
  if (UNVERIFIED_CLAIMS.test(text)) {
    return { ok: false, error: "AI menulis klaim yang belum tentu benar. Coba lagi atau tulis sendiri." };
  }
  return { ok: true, value: text.slice(0, AI_DESCRIPTION_MAX) };
}

export interface SuggestedGroup {
  name: string;
  minSelect: number;
  maxSelect: number;
  options: string[];
}

export function parseSuggestedGroups(raw: unknown, existingNames: readonly string[]): SuggestedGroup[] {
  const groups = typeof raw === "object" && raw !== null ? (raw as { groups?: unknown }).groups : undefined;
  if (!Array.isArray(groups)) return [];
  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  const result: SuggestedGroup[] = [];
  for (const group of groups.slice(0, 10)) {
    if (result.length === 3) break;
    if (typeof group !== "object" || group === null) continue;
    const g = group as Record<string, unknown>;
    const name = typeof g.name === "string" ? g.name.trim().slice(0, NAME_MAX_LENGTH) : "";
    if (!name || taken.has(name.toLowerCase())) continue;
    // "Oat milk" and "oat Milk" are one option; the first spelling wins.
    const seen = new Set<string>();
    const options = (Array.isArray(g.options) ? g.options : [])
      .filter((o): o is string => typeof o === "string")
      .map((o) => o.trim().slice(0, NAME_MAX_LENGTH))
      .filter((o) => o && !seen.has(o.toLowerCase()) && seen.add(o.toLowerCase()))
      .slice(0, 6);
    if (options.length < 2) continue;
    const maxSelect = Number.isInteger(g.maxSelect)
      ? Math.min(Math.max(g.maxSelect as number, 1), options.length, MAX_SELECT_LIMIT)
      : 1;
    const minSelect = Number.isInteger(g.minSelect) ? Math.min(Math.max(g.minSelect as number, 0), maxSelect) : 0;
    taken.add(name.toLowerCase());
    result.push({ name, minSelect, maxSelect, options });
  }
  return result;
}
