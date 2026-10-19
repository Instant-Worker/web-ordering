import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { formatIdr } from "@/lib/ordering/cart";
import { getOrderingCopy } from "@/lib/ordering/copy";
import type { LoyaltyMember, LoyaltyView } from "@/lib/ordering/loyalty";

vi.mock("@/lib/telemetry/browser", () => ({ track: () => {} }));
const { LoyaltySummary } = await import("@/components/ordering/LoyaltySheet");

/*
 * The loyalty sheet's signed-in view over the four states of ADR-064 (review of #331 and #335):
 * verified or not, with WhatsApp verification available or not. Spending needs a verified number,
 * so "Pakai" and "Tukar" show only then; an unverified number gets "Kirim kode WhatsApp" when codes
 * can be sent, and the PM's sentence when they cannot.
 */

const copy = getOrderingCopy("id");
const member: LoyaltyMember = {
  firstName: null,
  points: 500,
  pointsValue: 0,
  tier: null,
  nextTier: null,
  nextExpiry: null,
  vouchers: [{ code: "HEMAT-1", name: "Hemat 10rb", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 0, expiresAt: "2026-12-31T00:00:00.000Z", channels: null }],
  rewards: [{ programId: "p1", name: "Hadiah 60 poin", pointsCost: 60, discountType: "amount", value: 5_000, maxDiscount: null, minSpend: 0, affordable: true }],
};

function render(input: { verified: boolean; verificationAvailable: boolean; requiresVerification?: boolean; withMember?: boolean; member?: LoyaltyMember }): string {
  const view: LoyaltyView = {
    active: true,
    requiresVerification: input.requiresVerification ?? false,
    verificationAvailable: input.verificationAvailable,
    available: true,
    session: { phone: "+62 812-xxxx-7890", verified: input.verified },
    canSpend: input.verified,
    member: input.withMember === false ? null : (input.member ?? member),
  };
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(LoyaltySummary, { copy, view, member: view.member, voucherCode: null, busy: null, date: (iso: string) => iso.slice(0, 10), onUse: noop, onRedeem: noop, onVerify: noop, onSignOut: noop }),
  );
}

/** The text of the first element with this class, tags stripped. */
const textOf = (html: string, className: string) => {
  const match = new RegExp(`<(\\w+)[^>]*class="${className}"[^>]*>([\\s\\S]*?)</\\1>`).exec(html);
  return match ? match[2].replace(/<[^>]+>/g, "").trim() : null;
};

/** The visible text of the buttons, in order. */
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());

describe("the loyalty sheet's signed-in view (ADR-064)", () => {
  it("verified, codes available: spends, and asks for no code", () => {
    const html = render({ verified: true, verificationAvailable: true });
    expect(buttons(html)).toEqual(expect.arrayContaining([copy.loyalty.use, copy.loyalty.redeem]));
    expect(buttons(html)).not.toContain(copy.loyalty.sendCode);
    expect(html).not.toContain(copy.loyalty.verifyToSpend);
  });

  it("verified, codes not available: still spends, since the number was verified", () => {
    const html = render({ verified: true, verificationAvailable: false });
    expect(buttons(html)).toEqual(expect.arrayContaining([copy.loyalty.use, copy.loyalty.redeem]));
    expect(html).not.toContain(copy.loyalty.spendUnavailable);
  });

  it("unverified, codes available: shows the balance, no spend buttons, and offers the code", () => {
    const html = render({ verified: false, verificationAvailable: true });
    expect(textOf(html, "loyalty-card__points")).toBe("500");
    expect(buttons(html)).not.toContain(copy.loyalty.use);
    expect(buttons(html)).not.toContain(copy.loyalty.redeem);
    expect(buttons(html)).toContain(copy.loyalty.sendCode);
    expect(html).toContain(copy.loyalty.verifyToSpend);
  });

  it("unverified, codes not available: no spend buttons, no code button, and the PM's sentence", () => {
    const html = render({ verified: false, verificationAvailable: false });
    expect(buttons(html)).not.toContain(copy.loyalty.use);
    expect(buttons(html)).not.toContain(copy.loyalty.sendCode);
    expect(html).toContain(copy.loyalty.spendUnavailable);
  });

  it("shows what the points are worth, the tier, the way to the next tier and the next expiry (review of #339)", () => {
    const full: LoyaltyMember = {
      ...member,
      points: 1_250,
      pointsValue: 12_500,
      tier: { name: "Silver", color: "#9ca3af", rank: 2 },
      nextTier: { name: "Gold", remainingSpend: 150_000 },
      nextExpiry: { points: 200, expiresAt: "2026-11-30T00:00:00.000Z" },
    };
    const html = render({ verified: true, verificationAvailable: true, member: full });
    expect(textOf(html, "loyalty-card__points")).toBe((1_250).toLocaleString("id-ID"));
    expect(html).toContain(copy.loyalty.pointsWorth(formatIdr(12_500)));
    expect(textOf(html, "loyalty-card__tier")).toBe(`${copy.loyalty.tier}Silver`);
    expect(html).toContain("background:#9ca3af");
    expect(html).toContain(copy.loyalty.nextTier("Gold", formatIdr(150_000)));
    expect(html).toContain(copy.loyalty.expiring((200).toLocaleString("id-ID"), "2026-11-30"));
    // With no value, tier, next tier or expiry, none of those lines is drawn.
    const bare = render({ verified: true, verificationAvailable: true });
    expect(bare).not.toContain(copy.loyalty.pointsWorth(""));
    expect(textOf(bare, "loyalty-card__tier")).toBeNull();
  });

  it("unverified with no balance shown because the store asks for a code: offers the code to see it (#324 review)", () => {
    const html = render({ verified: false, verificationAvailable: true, requiresVerification: true, withMember: false });
    expect(html).toContain(copy.loyalty.verifyToView);
    expect(buttons(html)).toContain(copy.loyalty.sendCode);
    const plain = render({ verified: true, verificationAvailable: true, withMember: false });
    expect(plain).toContain(copy.loyalty.noMember);
    expect(buttons(plain)).not.toContain(copy.loyalty.sendCode);
  });
});
