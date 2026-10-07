/**
 * The one formula guard for every CSV Studio exports (orders, sales, CRM). Guests type their own
 * names, so a cell can hold "=HYPERLINK(...)". Spreadsheets skip leading spaces and line breaks
 * before reading a formula, so text that starts with = + - @ after any whitespace, or with a tab or
 * carriage return, gets a leading apostrophe and is shown as text.
 */
export function guardFormula(text: string): string {
  return /^\s*[=+\-@]/.test(text) || /^[\t\r]/.test(text) ? `'${text}` : text;
}
