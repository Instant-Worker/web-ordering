/**
 * Fills a message's {{variables}} (ADR-069). Pure, so the Kirim promo preview and the sent message are
 * the same words. A promo sent without a voucher has no code, value or end date: those variables are
 * taken out instead of left empty (#584), and on a text of several lines their whole line goes. Any
 * other variable without a value is left empty, as it always was.
 */

/** The variables that only a voucher fills. */
export const VOUCHER_VARIABLES = ["kode_voucher", "nilai_voucher", "berlaku_sampai"] as const;

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;
const VOUCHER = new Set<string>(VOUCHER_VARIABLES);

type Vars = Readonly<Record<string, string | undefined>>;

const missing = (key: string, vars: Vars) => VOUCHER.has(key) && !vars[key];

/** The gap a removed variable leaves: no space before punctuation, no empty brackets or bold marks, no double spaces. */
function tidy(line: string): string {
  return line
    .replace(/\(\s*\)/g, "")
    .replace(/\*\s*\*/g, "")
    .replace(/[ \t]+([,.!?;:)])/g, "$1")
    .replace(/([,;])(?=[^\s\d])/g, "$1 ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * The text without the voucher variables that have no value (and, on a text of several lines, without
 * their lines). Every other {{variable}} stays, so a preview can still mark what fills it.
 */
export function withoutMissingVoucher(body: string, vars: Vars): string {
  const gap = (line: string) => [...line.matchAll(PLACEHOLDER)].some((m) => missing(m[1]!, vars));
  let lines = body.split("\n");
  if (lines.filter((line) => line.trim()).length > 1) lines = lines.filter((line) => !gap(line));
  return lines.map((line) => (gap(line) ? tidy(line.replace(PLACEHOLDER, (m, key: string) => (missing(key, vars) ? "" : m))) : line)).join("\n");
}

/** Whether the text uses a variable only a voucher fills. */
export function usesVoucherVariable(body: string): boolean {
  return [...body.matchAll(PLACEHOLDER)].some((m) => VOUCHER.has(m[1]!));
}

/**
 * Whether the text has no words left once a promo without a voucher drops the voucher variables: such
 * a text would be sent empty, which OpenWA refuses for good (Hermes on #594). Any other variable, such
 * as {{nama}} or {{hadiah}}, counts as words. A text with no voucher variable loses nothing, so it is
 * never refused by this rule: "🎉🎉🎉" after a first order stays the owner's choice (Hermes on #600).
 */
export function emptyWithoutVoucher(body: string): boolean {
  if (!usesVoucherVariable(body)) return false;
  return !/[\p{L}\p{N}]/u.test(withoutMissingVoucher(body, {}).replace(PLACEHOLDER, "x"));
}

/**
 * "Kak" stands in for a guest with no name, and the styles already say "Halo Kak {{nama}}": the greeting
 * must not read "Kak Kak" (PM CRM, 29 Oct). One rule for the sent text and the preview.
 */
const REPEATED_KAK = /\b(Kak)(?:[ \t]+Kak\b)+/gi;

/** The first word of a guest's name for {{nama}}; "Kak" when there is none, also for a name of spaces only (#692). */
export function firstNameOrKak(fullName: string | null | undefined): string {
  return fullName?.trim().split(/\s+/)[0] || "Kak";
}

export function fillMessage(body: string, vars: Vars): string {
  return withoutMissingVoucher(body, vars)
    .replace(PLACEHOLDER, (_, key: string) => vars[key] ?? "")
    .replace(REPEATED_KAK, "$1")
    .replace(/[ \t]{2,}/g, " ");
}

/** The same rule on a preview's parts: "Kak Kak" inside a text part is one, and a filled name starting with "Kak" ("Kak", "Kak Rani") right after "Kak " loses its leading Kak words. */
export function withoutRepeatedKak<P extends { text: string; filled: boolean }>(parts: readonly P[]): P[] {
  const out = parts.map((p) => ({ ...p, text: p.filled ? p.text : p.text.replace(REPEATED_KAK, "$1") }));
  out.forEach((p, i) => {
    if (i === 0 || !p.filled || !/^kak\b/i.test(p.text) || !/\bkak[ \t]+$/i.test(out[i - 1]!.text)) return;
    const rest = p.text.replace(/^(?:kak\b[ \t]*)+/i, "");
    // A bare "Kak" leaves nothing: the "Kak " before it loses its space too, as the sent text does.
    if (rest === "") out[i - 1]!.text = out[i - 1]!.text.trimEnd();
    p.text = rest;
  });
  return out.filter((p) => p.text !== "");
}
