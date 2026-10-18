/**
 * The one formula guard for every CSV Studio exports (orders, sales, CRM). Guests type their own
 * names, so a cell can hold "=HYPERLINK(...)". Spreadsheets skip leading spaces and line breaks
 * before reading a formula, so text that starts with = + - @ after any whitespace, or with a tab or
 * carriage return, gets a leading apostrophe and is shown as text.
 *
 * The same goes for every line after a line break inside the value (#147): an importer that splits
 * physical lines before it parses quotes, or that re-saves the field without quotes, reads such a line
 * as a cell of its own. Each line that would start a formula gets its own apostrophe.
 */
const STARTS_FORMULA = /^[^\S\r\n\u2028\u2029]*[=+\-@]|^\t/;
const LINE_BREAK = /(\r\n|[\r\n\u2028\u2029])/;

export function guardFormula(text: string): string {
  const guarded = /^\s*[=+\-@]/.test(text) || /^[\t\r]/.test(text) ? `'${text}` : text;
  if (!LINE_BREAK.test(text)) return guarded;
  // split with a capture group keeps the breaks at the odd indexes; index 0 is the first line,
  // which the whole-value rule above already covers.
  return guarded
    .split(LINE_BREAK)
    .map((part, i) => (i > 0 && i % 2 === 0 && STARTS_FORMULA.test(part) ? `'${part}` : part))
    .join("");
}
