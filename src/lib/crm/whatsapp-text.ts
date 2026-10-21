/** A run of a WhatsApp text: WhatsApp shows *x* (on one line) as bold. */
export type WhatsAppRun = { text: string; bold: boolean };

/** Splits a WhatsApp text into plain and bold runs, the way WhatsApp renders it. Pure and client-safe. */
export function whatsAppRuns(text: string): WhatsAppRun[] {
  return text
    .split(/\*([^*\n]+)\*/g)
    .map((part, i) => ({ text: part, bold: i % 2 === 1 }))
    .filter((run) => run.text !== "");
}

/** A piece of a filled preview: its text, whether WhatsApp shows it bold, and whether a variable filled it. */
export type WhatsAppSegment = { text: string; bold: boolean; filled: boolean };

/**
 * Bold across the pieces of a filled text (#599 S4): `*{{kode_voucher}}*` puts its stars in the
 * pieces around the code, so each piece alone would show them raw. The pieces are joined, *x* is
 * found the way `whatsAppRuns` finds it, and the result is cut again where bold or filled changes.
 */
export function whatsAppSegments(parts: readonly { text: string; filled: boolean }[]): WhatsAppSegment[] {
  const full = parts.map((p) => p.text).join("");
  const filled: boolean[] = [];
  for (const p of parts) for (let i = 0; i < p.text.length; i++) filled.push(p.filled);
  const bold = new Array<boolean>(full.length).fill(false);
  const drop = new Array<boolean>(full.length).fill(false);
  for (const m of full.matchAll(/\*([^*\n]+)\*/g)) {
    drop[m.index] = true;
    drop[m.index + m[0].length - 1] = true;
    for (let i = m.index + 1; i < m.index + m[0].length - 1; i++) bold[i] = true;
  }
  const out: WhatsAppSegment[] = [];
  for (let i = 0; i < full.length; i++) {
    if (drop[i]) continue;
    const last = out[out.length - 1];
    if (last && last.bold === bold[i] && last.filled === filled[i]) last.text += full[i];
    else out.push({ text: full[i]!, bold: bold[i]!, filled: filled[i]! });
  }
  return out;
}
