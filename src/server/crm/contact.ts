/**
 * Phone numbers and emails as CRM stores them. A customer is found by these values, so the same
 * number typed as 0812…, 62812… or +62 812-… must become one value.
 */

export { normalizePhone } from "@/lib/contact";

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

/** "+6281234567890" → "+62 812-****-7890"; a number erased with its guest (#748) is already "****7890" and stays so. */
export function maskPhone(phone: string): string {
  if (/^\*{4}\d{4}$/.test(phone)) return phone;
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

/** "rani.putri@gmail.com" → "ra***@gmail.com"; a one- or two-letter name keeps only its first letter. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  const local = email.slice(0, at);
  return `${local.slice(0, local.length > 2 ? 2 : 1)}***${email.slice(at)}`;
}

/**
 * Whether CRM screens and exports show a customer's contact in full or masked (#550, UU PDP). Masking
 * happens in the server functions that read customers, so a masked viewer's response never carries
 * the full number or email.
 */
export type ContactView = "full" | "masked";

/** "+6281234565678" → "0812****5678": the first and last four digits, in the national form staff read. */
export function maskStaffPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const national = digits.startsWith("62") ? `0${digits.slice(2)}` : digits;
  if (national.length < 9) return "****";
  return `${digits.startsWith("62") ? "" : "+"}${national.slice(0, 4)}****${national.slice(-4)}`;
}

/** "jamal@gmail.com" → "j***@gmail.com". */
export function maskStaffEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email[0]}***${email.slice(at)}`;
}

/** A phone number or email as `view` allows; a full number in the national form "0812-3456-7890". */
export function contactFor(kind: "phone" | "email", value: string, view: ContactView): string {
  if (kind === "phone") return view === "full" ? formatPhone(value) : maskStaffPhone(value);
  return view === "full" ? value : maskStaffEmail(value);
}

/**
 * The contact a report shows for a customer: the phone number, or the email when there is none, in
 * the same forms as the screens (#551). The national form also keeps a spreadsheet from reading a
 * leading "+" as a formula.
 */
export function reportContact(phone: string | null, email: string | null, full: boolean): string {
  if (phone) return contactFor("phone", phone, full ? "full" : "masked");
  if (email) return contactFor("email", email, full ? "full" : "masked");
  return "";
}
