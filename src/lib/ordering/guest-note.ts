/*
 * The guest's last chat message, shown to staff on a "Panggil staf" card (#1126). It is untrusted text
 * a guest typed, so it is cut short and anything that looks like a card, phone, NIK or OTP is removed
 * before it is stored: staff need the reason, not the secret.
 */

export const GUEST_NOTE_MAX = 80;

const SECRET_WORD = /\b(otp|pin|cvv|cvc|password|kata\s+sandi|kode\s+verifikasi|verification\s+code)\b/i;

/** The note to store, or null when nothing safe is left. */
export function cleanGuestNote(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // A word that introduces a secret: drop the whole message rather than guess where the secret ends.
  if (SECRET_WORD.test(raw)) return null;
  const text = raw
    .replace(/\p{C}+/gu, " ")
    // Six or more digits, with the spaces, dots, dashes or a plus a card, phone or NIK is typed with.
    .replace(/\+?\d(?:[\s.-]?\d){5,}/g, "•••")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || !/[\p{L}\p{N}]/u.test(text.replace(/•/g, ""))) return null;
  const chars = Array.from(text);
  return chars.length <= GUEST_NOTE_MAX ? text : `${chars.slice(0, GUEST_NOTE_MAX - 1).join("").trimEnd()}…`;
}
