import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { loyaltyText, type LoyaltyMember, type LoyaltyView } from "@/lib/ordering/loyalty";

vi.mock("@/lib/telemetry/browser", () => ({ track: () => {} }));
const { LoyaltySummary } = await import("@/components/ordering/LoyaltySheet");

/*
 * "Poin saya" in stamp mode (#405 unit 7, design crm-c4-poin-saya): a card of circles instead of the
 * points card, with an accessible name; the card-full voucher sits in the voucher list; "Tukar poin" is
 * gone. A full card that waits for verification says so in PM CRM's words.
 */

const copy = getOrderingCopy("id");
const voucher = { code: "KOPI-1", name: "Hadiah kartu stempel: Kopi Susu", discountType: "free_dish" as const, value: 0, maxDiscount: null, minSpend: 0, expiresAt: "2026-12-31T00:00:00.000Z", channels: null };
const member = (stampCard: LoyaltyMember["stampCard"], points = stampCard?.filled ?? 0): LoyaltyMember => ({
  firstName: null,
  points,
  pointsValue: 0,
  tier: null,
  nextTier: null,
  nextExpiry: null,
  vouchers: [voucher],
  rewards: [],
  stampCard,
});

function render(mode: "points" | "stamps", m: LoyaltyMember): string {
  const view: LoyaltyView = {
    active: true,
    requiresVerification: true,
    verificationAvailable: true,
    available: true,
    session: { phone: "+62 812-xxxx-7890", verified: true },
    canSpend: true,
    member: m,
    mode,
    stampsPerCard: 9,
  };
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(LoyaltySummary, { copy, view, member: m, voucherCode: null, busy: null, date: (iso: string) => iso.slice(0, 10), onUse: noop, onRedeem: noop, onVerify: noop, onRejoin: noop, onSignOut: noop }),
  );
}

const count = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].length;

describe("the stamp card on Poin saya (#405 unit 7)", () => {
  it("shows a card of circles with its count as the accessible name, and the reward voucher in the list", () => {
    const html = render("stamps", member({ filled: 4, perCard: 9, waitingVerification: false }));
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="4 dari 9 stempel"');
    expect(count(html, /class="loyalty-stamp(?: loyalty-stamp--filled)?"/g)).toBe(9);
    expect(count(html, /class="loyalty-stamp loyalty-stamp--filled"/g)).toBe(4);
    expect(html).toContain("Hadiah kartu stempel: Kopi Susu");
    expect(html).toContain(copy.loyalty.stamps.left(5));
  });

  it("has no points card and no Tukar poin in stamp mode", () => {
    const html = render("stamps", member({ filled: 4, perCard: 9, waitingVerification: false }));
    expect(html).not.toContain("loyalty-card__points");
    expect(html).not.toContain(copy.loyalty.rewards);
    expect(html).not.toContain(copy.loyalty.noRewards);
  });

  it("says a full card waits for verification, in PM CRM's exact words", () => {
    const html = render("stamps", member({ filled: 9, perCard: 9, waitingVerification: true }, 9));
    expect(copy.loyalty.stamps.fullWaiting).toBe("Kartu penuh! Verifikasi nomormu untuk menerima hadiah");
    expect(html).toContain(copy.loyalty.stamps.fullWaiting);
    expect(count(html, /class="loyalty-stamp loyalty-stamp--filled"/g)).toBe(9);
  });

  it("never promises a voucher right away on a full card once the reward is back on sale (#579 item 1)", () => {
    const html = render("stamps", member({ filled: 9, perCard: 9, waitingVerification: false, waitingReward: false }, 9));
    expect(html).toContain(copy.loyalty.stamps.fullNext);
    expect(html).not.toContain(copy.loyalty.stamps.rewardNote);
    expect(html).not.toContain("langsung");
  });

  it("speaks to the guest as kamu in every stamp line, like the rest of the sheet (#579 item 3)", () => {
    for (const [key, line] of Object.entries(copy.loyalty.stamps)) {
      if (typeof line === "string") expect(line, key).not.toMatch(/\bAnda\b/);
    }
  });

  it("does not say it waits when the card is not full (reverse case)", () => {
    expect(render("stamps", member({ filled: 8, perCard: 9, waitingVerification: false }))).not.toContain(copy.loyalty.stamps.fullWaiting);
  });

  it("keeps the points card and Tukar poin in points mode (reverse case)", () => {
    const html = render("points", member(null, 500));
    expect(html).toContain("loyalty-card__points");
    expect(html).toContain(copy.loyalty.rewards);
    expect(html).not.toContain('role="img"');
  });
});

describe("stamp copy in both languages (#405 unit 7)", () => {
  const en = getOrderingCopy("en");

  it("has every stamp line in Indonesian and English", () => {
    expect(Object.keys(en.loyalty.stamps).sort()).toEqual(Object.keys(copy.loyalty.stamps).sort());
    expect(copy.loyalty.stamps.label(4, 9)).toBe("4 dari 9 stempel");
    expect(en.loyalty.stamps.label(4, 9)).toBe("4 of 9 stamps");
    expect(copy.phoneLabelStamps).toBe("Nomor HP untuk stempel");
    expect(en.phoneLabelStamps).toBeTruthy();
    expect(en.phoneHintStamps).toBeTruthy();
  });

  it("is what checkout and the Poin saya button say in stamp mode", () => {
    const checkout = readFileSync("src/components/ordering/CheckoutExperience.tsx", "utf8");
    expect(checkout).toContain("copy.phoneLabelStamps");
    expect(checkout).toContain("copy.phoneHintStamps");
    expect(checkout).toContain("copy.loyalty.stamps.phoneFromSession");
    const sheet = readFileSync("src/components/ordering/LoyaltySheet.tsx", "utf8");
    expect(sheet).toContain("copy.loyalty.stamps.open(");
    // The stamp sentences come through loyaltyText (#557 QA S4).
    expect(sheet).toContain("text.earnOnly");
  });
});

describe("an unverified number in stamp mode (#405, PM CRM: no exception to #365)", () => {
  function renderUnverified(m: LoyaltyMember | null): string {
    const view: LoyaltyView = {
      active: true,
      requiresVerification: true,
      verificationAvailable: true,
      available: true,
      session: { phone: "+62 812-xxxx-7890", verified: false },
      canSpend: false,
      member: m,
      mode: "stamps",
      stampsPerCard: 9,
    };
    const noop = () => {};
    return renderToStaticMarkup(
      createElement(LoyaltySummary, { copy, view, member: m, voucherCode: null, busy: null, date: (iso: string) => iso.slice(0, 10), onUse: noop, onRedeem: noop, onVerify: noop, onRejoin: noop, onSignOut: noop }),
    );
  }

  it("asks to verify to see stamps and rewards, in PM CRM's words", () => {
    expect(copy.loyalty.stamps.verifyToView).toBe("Verifikasi nomormu untuk melihat stempel dan hadiah.");
    expect(renderUnverified(null)).toContain(copy.loyalty.stamps.verifyToView);
  });

  it("never shows a stamp count or a full card, even if an account reached the sheet", () => {
    const html = renderUnverified(member({ filled: 9, perCard: 9, waitingVerification: true }, 9));
    expect(html).not.toContain('role="img"');
    expect(html).not.toContain("loyalty-stamp");
    expect(html).not.toContain(copy.loyalty.stamps.fullWaiting);
    expect(html).not.toContain(copy.loyalty.stamps.label(9, 9));
    expect(html).not.toMatch(/\b9\b/);
    expect(html).not.toContain(voucher.name);
  });
});

describe("no points words in stamp mode on the guest pages (#557 QA S4)", () => {
  const keys = ["open", "title", "close", "signIn", "noVerification", "spendUnavailable", "noMember", "earnOnly", "verifyToView"] as const;

  it("swaps every sentence that names points for its stamp version, in both languages", () => {
    for (const [lang, word] of [["id", /poin/i], ["en", /point/i]] as const) {
      const text = loyaltyText(getOrderingCopy(lang), "stamps");
      for (const key of keys) expect(text[key], `${lang} ${key}`).not.toMatch(word);
    }
    expect(loyaltyText(copy, "stamps")).toMatchObject({ open: "Stempel saya", title: "Stempel dan voucher", signIn: "Kumpulkan stempel" });
  });

  it("keeps the points sentences in points mode (reverse case)", () => {
    const text = loyaltyText(copy, "points");
    for (const key of keys) expect(text[key]).toBe(copy.loyalty[key]);
    expect(loyaltyText(copy, undefined).title).toBe(copy.loyalty.title);
  });

  it("reads those sentences through loyaltyText in the sheet, not copy.loyalty", () => {
    const source = readFileSync("src/components/ordering/LoyaltySheet.tsx", "utf8");
    for (const key of keys) expect(source, key).not.toMatch(new RegExp(`copy\\.loyalty\\.${key}\\b`));
    expect(source).toMatch(/loyaltyText\(/);
  });

  it("shows no tier card and no level-up line in stamp mode, even if a tier reached the sheet", () => {
    const html = render("stamps", { ...member({ filled: 4, perCard: 9, waitingVerification: false }), tier: { name: "Gold", color: "#c90", rank: 1 }, nextTier: { name: "Platinum", remainingSpend: 50_000 } });
    expect(html).not.toContain(copy.loyalty.tier);
    expect(html).not.toContain("Platinum");
  });
});

describe("the stamp expiry line (PM CRM on QA S4 item 5)", () => {
  it("reads \"{jumlah} stempel hangus {tanggal}\"", () => {
    expect(copy.loyalty.stamps.expiring("2", "15 Des")).toBe("2 stempel hangus 15 Des");
    const html = render("stamps", { ...member({ filled: 4, perCard: 9, waitingVerification: false }), nextExpiry: { points: 2, expiresAt: "2026-12-15T00:00:00.000Z" } });
    expect(html).toContain("2 stempel hangus 2026-12-15");
  });
});

describe("a full card while the reward is not on sale (#573 U-A, review 5594572092 minor 1)", () => {
  it("says the reward is unavailable here and the stamps are kept, instead of promising a voucher", () => {
    const html = render("stamps", member({ filled: 9, perCard: 9, waitingVerification: false, waitingReward: true }, 9));
    expect(copy.loyalty.stamps.waitingReward).toBe("Kartu penuh, hadiah sedang tidak tersedia di cabang ini. Stempelmu tetap.");
    expect(html).toContain(copy.loyalty.stamps.waitingReward);
    expect(html).not.toContain(copy.loyalty.stamps.rewardNote);
  });

  it("keeps the voucher note when the reward is on sale (reverse case)", () => {
    const html = render("stamps", member({ filled: 4, perCard: 9, waitingVerification: false, waitingReward: false }));
    expect(html).toContain(copy.loyalty.stamps.rewardNote);
    expect(html).not.toContain(copy.loyalty.stamps.waitingReward);
  });

  it("has the English sentence too", () => {
    expect(getOrderingCopy("en").loyalty.stamps.waitingReward).not.toMatch(/point/i);
  });
});

