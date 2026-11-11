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
 * verified or not, with WhatsApp verification available or not. A number without a code only collects
 * points (#365): it reads "Poin akan masuk ke nomor ini" and nothing about the account, plus "Kirim kode
 * WhatsApp" when codes can be sent. Only a verified number sees points, tier, vouchers and rewards.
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

function render(input: { verified: boolean; verificationAvailable: boolean; requiresVerification?: boolean; withMember?: boolean; member?: LoyaltyMember; erased?: boolean }): string {
  const view: LoyaltyView = {
    active: true,
    requiresVerification: input.requiresVerification ?? false,
    verificationAvailable: input.verificationAvailable,
    available: true,
    session: { phone: "+62 812-xxxx-7890", verified: input.verified },
    canSpend: input.verified,
    member: input.withMember === false ? null : (input.member ?? member),
    erased: input.erased,
  };
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(LoyaltySummary, { copy, view, member: view.member, voucherCode: null, busy: null, date: (iso: string) => iso.slice(0, 10), onUse: noop, onRedeem: noop, onVerify: noop, onRejoin: noop, onSignOut: noop }),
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
    expect(html).not.toContain(copy.loyalty.verifyToView);
  });

  it("verified, codes not available: still spends, since the number was verified", () => {
    const html = render({ verified: true, verificationAvailable: false });
    expect(buttons(html)).toEqual(expect.arrayContaining([copy.loyalty.use, copy.loyalty.redeem]));
    expect(html).not.toContain(copy.loyalty.spendUnavailable);
  });

  /** Nothing of the account: no points card, tier, voucher or reward, and no "this number has no points yet". */
  const expectNoAccount = (html: string) => {
    expect(textOf(html, "loyalty-card__points")).toBeNull();
    expect(textOf(html, "loyalty-card__tier")).toBeNull();
    expect(html).not.toContain('class="loyalty-card"');
    for (const text of [copy.loyalty.vouchers, copy.loyalty.rewards, copy.loyalty.noMember, copy.loyalty.noVouchers, "HEMAT-1", "Hemat 10rb", "Hadiah 60 poin", "500"]) {
      expect(html).not.toContain(text);
    }
    expect(buttons(html)).not.toContain(copy.loyalty.use);
    expect(buttons(html)).not.toContain(copy.loyalty.redeem);
  };

  it("unverified, codes available: says points go to this number, shows nothing of the account, and offers the code (#365)", () => {
    const html = render({ verified: false, verificationAvailable: true, withMember: false });
    expect(copy.loyalty.earnOnly).toBe("Poin akan masuk ke nomor ini.");
    expect(html).toContain(copy.loyalty.earnOnly);
    expect(html).toContain(copy.loyalty.verifyToView);
    expect(buttons(html)).toContain(copy.loyalty.sendCode);
    expectNoAccount(html);
  });

  it("unverified, codes not available: points go to this number, and why they cannot be seen yet (#365)", () => {
    const html = render({ verified: false, verificationAvailable: false, withMember: false });
    expect(html).toContain(copy.loyalty.earnOnly);
    expect(html).toContain(copy.loyalty.spendUnavailable);
    expect(html).not.toContain(copy.loyalty.verifyToView);
    expect(buttons(html)).not.toContain(copy.loyalty.sendCode);
    expectNoAccount(html);
  });

  it("unverified: draws no account even if an older server sent one (#365)", () => {
    for (const verificationAvailable of [true, false]) {
      const html = render({ verified: false, verificationAvailable });
      expect(html).toContain(copy.loyalty.earnOnly);
      expectNoAccount(html);
    }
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

  it("unverified after the store started asking for a code: the same view, with the code to see the account (#324 review)", () => {
    const html = render({ verified: false, verificationAvailable: true, requiresVerification: true, withMember: false });
    expect(html).toContain(copy.loyalty.earnOnly);
    expect(html).toContain(copy.loyalty.verifyToView);
    expect(buttons(html)).toContain(copy.loyalty.sendCode);
    expect(html).toBe(render({ verified: false, verificationAvailable: true, requiresVerification: false, withMember: false }));
  });

  it("verified with no member yet: says the number has no points yet, and asks for no code", () => {
    const plain = render({ verified: true, verificationAvailable: true, withMember: false });
    expect(plain).toContain(copy.loyalty.noMember);
    expect(plain).not.toContain(copy.loyalty.earnOnly);
    expect(buttons(plain)).not.toContain(copy.loyalty.sendCode);
  });
});

describe("a verified number whose data was erased (#748)", () => {
  it("says so and offers Daftar lagi instead of the plain 'no points' line", () => {
    const html = render({ verified: true, verificationAvailable: true, withMember: false, erased: true });
    expect(html).toContain(copy.loyalty.erasedTitle);
    expect(html).toContain(copy.loyalty.erasedNote);
    expect(buttons(html)).toContain(copy.loyalty.rejoin);
    expect(html).not.toContain(copy.loyalty.noMember);
  });

  it("shows the plain line for a number that was never erased", () => {
    const html = render({ verified: true, verificationAvailable: true, withMember: false });
    expect(html).toContain(copy.loyalty.noMember);
    expect(buttons(html)).not.toContain(copy.loyalty.rejoin);
  });
});
