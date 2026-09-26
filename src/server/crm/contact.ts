/**
 * Phone numbers and emails as CRM stores them. A customer is found by these values, so the same
 * number typed as 0812…, 62812… or +62 812-… must become one value.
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

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 254 || !EMAIL.test(value)) return null;
  return value;
}

/** "Jamal Baharun" → "Jam***", for screens others can see, such as a kiosk. */
export function maskName(name: string | null | undefined): string {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  if (!first) return "Pelanggan";
  if (first.length <= 3) return `${first[0]}***`;
  return `${first.slice(0, 3)}***`;
}

/** "+6281234567890" → "+62 812-****-7890". */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 8) return "****";
  const country = digits.startsWith("62") ? "62" : digits.slice(0, 2);
  const rest = digits.slice(country.length);
  return `+${country} ${rest.slice(0, 3)}-****-${rest.slice(-4)}`;
}

/** "+6281234567890" → "0812-3456-7890", how staff in Indonesia read a number. */
export function formatPhone(phone: string): string {
  if (!phone.startsWith("+62")) return phone;
  const national = `0${phone.slice(3)}`;
  return national.replace(/^(\d{4})(\d{4})(\d+)$/, "$1-$2-$3");
}
