/**
 * Phone numbers as Servana stores them, shared by the guest checkout, Counter and CRM. A customer is
 * found by this value, so the same number typed as 0812…, 62812… or +62 812-… must become one value.
 */

/** E.164 for a phone number, defaulting to Indonesia (+62). Null when it cannot be a phone number. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith("+");
  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  if (hasPlus) {
    // Already international.
  } else if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.startsWith("0")) {
    digits = `62${digits.slice(1)}`;
  } else if (digits.startsWith("8")) {
    digits = `62${digits}`;
  }
  // Indonesian mobile numbers are +62 8xx with 9 to 12 digits after the 62.
  if (digits.startsWith("62")) {
    const national = digits.slice(2);
    if (!/^8\d{8,11}$/.test(national) && !/^[2-7]\d{6,10}$/.test(national)) return null;
  }
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return `+${digits}`;
}

/**
 * An Indonesian mobile number (+62 8…, 9 to 12 digits after 62), or null. Counter's rule for a guest's
 * number (QA m2 on #610): the till gives points and sends WhatsApp, so a landline or a foreign number
 * typed there is a slip. `normalizePhone` stays lenient for the rest of Servana, which takes foreign
 * numbers on purpose (a tourist at web checkout, WhatsApp replies, CRM search) and store landlines.
 */
export function normalizeMobilePhone(raw: string | null | undefined): string | null {
  const phone = normalizePhone(raw);
  return phone && /^\+628\d{8,11}$/.test(phone) ? phone : null;
}
