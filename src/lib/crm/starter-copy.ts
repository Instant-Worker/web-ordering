/**
 * What the starter pack says about the automatic WhatsApp messages it switches on (#587 point 2). The
 * card and the toast name them, so the owner knows guests will start getting messages. No imports,
 * so the client card can read it.
 */

/** Short names, in the order the pack lists them. */
export const STARTER_MESSAGE_NAMES: Readonly<Record<string, string>> = {
  first_order: "pesanan pertama",
  birthday: "ulang tahun",
  inactive: "lama tidak datang",
};

function names(triggers: readonly string[]): string[] {
  return triggers.map((t) => STARTER_MESSAGE_NAMES[t]).filter((n): n is string => Boolean(n));
}

/** The card's line before the tap, or null when the pack switches on no message. */
export function starterMessagesPlan(triggers: readonly string[]): string | null {
  const list = names(triggers);
  if (!list.length) return null;
  return `Juga menyalakan ${list.length} pesan WhatsApp otomatis: ${list.join(", ")}.`;
}

/** The toast's sentence after the tap, or null when the run switched on no message. */
export function starterMessagesDone(triggers: readonly string[]): string | null {
  const list = names(triggers);
  if (!list.length) return null;
  return `${list.length} pesan otomatis dinyalakan: ${list.join(", ")}.`;
}
