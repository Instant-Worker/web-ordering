import { describe, expect, it } from "vitest";
import { luhnOk, normalizeExpiry, parseGuestCard } from "@/lib/payments/card";

const NOW = new Date("2026-11-14T10:00:00Z");
const good = { number: "4000 0000 0000 1091", expiry: "12/28", cvv: "737", holderName: "Sari Test", email: "sari@example.test", phone: "0812-3456-7890", address: "Jl. Uji 1", city: "Jakarta", state: "DKI Jakarta", postalCode: "12345", country: "id" };

describe("guest card form rules (PAY-14)", () => {
  it("accepts a real-looking card, drops spaces and dashes, and writes the expiry as MMYY", () => {
    const checked = parseGuestCard(good, NOW);
    expect(checked).toMatchObject({ ok: true, card: { number: "4000000000001091", expiry: "1228", phone: "081234567890", country: "ID" } });
  });

  it("checks the Luhn digit, the expiry month, a card that is past, and the CVV length", () => {
    expect(luhnOk("4000000000001091")).toBe(true);
    expect(luhnOk("4000000000001092")).toBe(false);
    expect(normalizeExpiry("11/26", NOW)).toBe("1126");
    expect(normalizeExpiry("10/26", NOW)).toBeNull();
    expect(normalizeExpiry("13/28", NOW)).toBeNull();
    expect(parseGuestCard({ ...good, cvv: "12" }, NOW)).toEqual({ ok: false, field: "cvv" });
  });

  it("names only the first bad field and never repeats what was typed", () => {
    const refused = parseGuestCard({ ...good, number: "4000 0000 0000 1092", email: "nope" }, NOW);
    expect(refused).toEqual({ ok: false, field: "number" });
    expect(JSON.stringify(refused)).not.toContain("1092");
    expect(parseGuestCard({ ...good, email: "nope" }, NOW)).toEqual({ ok: false, field: "email" });
    expect(parseGuestCard(null, NOW)).toEqual({ ok: false, field: "number" });
    expect(parseGuestCard({ ...good, country: "IDN" }, NOW)).toEqual({ ok: false, field: "country" });
  });
});
