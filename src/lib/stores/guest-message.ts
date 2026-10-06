/** Longest note a merchant may show guests while a store is paused or closed (ESB allows a short one too). */
export const GUEST_MESSAGE_MAX = 80;

export type GuestMessageResult = { ok: true; value: string | null } | { ok: false; error: string };

// Tabs and line breaks become spaces; other control characters (C0, DEL, C1) and the Unicode line and
// paragraph separators have no place in a one-line banner. Checked on the raw text, before the
// whitespace tidy-up, which would otherwise turn the separators into spaces.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/;

/** Trims and tidies the note; empty means none. Shared by the Studio form and the server, which checks again. */
export function normalizeGuestMessage(raw: string | null | undefined): GuestMessageResult {
  if (CONTROL.test(raw ?? "")) return { ok: false, error: "Pesan untuk tamu berisi karakter yang tidak bisa ditampilkan." };
  const text = (raw ?? "").replace(/[\t\r\n]+/g, " ").trim().replace(/\s+/g, " ");
  if (!text) return { ok: true, value: null };
  if ([...text].length > GUEST_MESSAGE_MAX) return { ok: false, error: `Pesan untuk tamu maksimal ${GUEST_MESSAGE_MAX} karakter.` };
  return { ok: true, value: text };
}
