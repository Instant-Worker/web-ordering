/**
 * A number as staff type it in a form: "25000", "25.000", "Rp 25.000" and "25 000" are all 25000. A dot counts only as a
 * thousands separator (groups of three), so "2.5" and "1.50" are not read as 25 and 150: they come back as typed, with the
 * dot, and the caller's own digits check refuses them (#1411). Whatever else was typed also comes back, minus spaces.
 */
export function unformatNumber(raw: string): string {
  const compact = raw.replace(/^\s*rp\.?\s*/i, "").replace(/\s+/g, "");
  return /^-?\d{1,3}(?:\.\d{3})+$/.test(compact) ? compact.replaceAll(".", "") : compact;
}
