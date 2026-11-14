import type { GuestCard } from "@/lib/integrations/payment-provider";

/*
 * The card a guest types (PAY-14). Pure, so the form and the route share one set of rules. Nothing here stores, logs or
 * returns a value the guest typed: a refusal names the field and nothing else (docs/security/card-payments.md).
 */

export const CARD_FIELDS = ["number", "expiry", "cvv", "holderName", "email", "phone", "address", "city", "state", "postalCode", "country"] as const;
export type CardField = (typeof CARD_FIELDS)[number];

/** The Luhn check every real card number passes; it catches a typo before the gateway sees it. */
export function luhnOk(digits: string): boolean {
  if (!/^\d{12,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** "12/28", "1228" and "12 / 28" all mean December 2028; returns MMYY or null. A card is good through the end of its month. */
export function normalizeExpiry(raw: string, now: Date): string | null {
  const digits = raw.replace(/[\s/.-]/g, "");
  if (!/^\d{4}$/.test(digits)) return null;
  const month = Number(digits.slice(0, 2));
  const year = 2000 + Number(digits.slice(2));
  if (month < 1 || month > 12) return null;
  const endOfMonth = Date.UTC(year, month, 1);
  return endOfMonth > now.getTime() ? digits : null;
}

const text = (value: unknown, max: number): string | null => (typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : null);

export type CardCheck = { ok: true; card: GuestCard } | { ok: false; field: CardField };

/** Checks what the guest typed. On failure only the first bad field is named. */
export function parseGuestCard(raw: unknown, now: Date = new Date()): CardCheck {
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const number = typeof o.number === "string" ? o.number.replace(/[\s-]/g, "") : "";
  if (!luhnOk(number)) return { ok: false, field: "number" };
  const expiry = typeof o.expiry === "string" ? normalizeExpiry(o.expiry, now) : null;
  if (!expiry) return { ok: false, field: "expiry" };
  const cvv = typeof o.cvv === "string" ? o.cvv.trim() : "";
  if (!/^\d{3,4}$/.test(cvv)) return { ok: false, field: "cvv" };
  const holderName = text(o.holderName, 100);
  if (!holderName) return { ok: false, field: "holderName" };
  const email = text(o.email, 200);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, field: "email" };
  const phone = typeof o.phone === "string" ? o.phone.replace(/[\s-]/g, "") : "";
  if (!/^\+?\d{8,15}$/.test(phone)) return { ok: false, field: "phone" };
  const address = text(o.address, 200);
  if (!address) return { ok: false, field: "address" };
  const city = text(o.city, 100);
  if (!city) return { ok: false, field: "city" };
  const state = text(o.state, 100);
  if (!state) return { ok: false, field: "state" };
  const postalCode = text(o.postalCode, 12);
  if (!postalCode) return { ok: false, field: "postalCode" };
  const country = typeof o.country === "string" ? o.country.trim().toUpperCase() : "";
  if (!/^[A-Z]{2}$/.test(country)) return { ok: false, field: "country" };
  return { ok: true, card: { number, expiry, cvv, holderName, email, phone, address, city, state, postalCode, country } };
}
