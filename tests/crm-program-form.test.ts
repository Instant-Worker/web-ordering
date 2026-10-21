import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PROGRAM, defaultModeFor, promoCapForForm, stampsForOrder, validateProgram } from "@/server/crm/program";
import { BUSINESS_TYPES } from "@/server/onboarding/profile";
import { loyaltyWords, stampProgress } from "@/server/crm/labels";

vi.mock("server-only", () => ({}));

/**
 * Review of #503: the merge left two "redeemRequiresVerified" checkboxes in the programme form.
 * `FormData.get` reads the first value and an unticked box sends none, so unticking the visible one
 * saved nothing. Every field name and element id on the page appears once.
 */
const PAGE = "src/app/admin/(app)/m/[merchant]/crm/program/page.tsx";

function repeated(source: string, attribute: "name" | "id"): string[] {
  const values = [...source.matchAll(new RegExp(`\\b${attribute}="([^"]+)"`, "g"))].map((m) => m[1]);
  // A radio group shares one name by design (Jenis program, #405); only the group's own name may repeat.
  const radioNames = new Set([...source.matchAll(/<input[^>]*type="radio"[^>]*name="([^"]+)"/g)].map((m) => m[1]));
  return [...new Set(values.filter((value, i) => values.indexOf(value) !== i && !(attribute === "name" && radioNames.has(value))))];
}

describe("Poin & hadiah programme form (#503 review)", () => {
  const source = readFileSync(PAGE, "utf8");

  it("names each field once, so a switch saves what it shows", () => {
    expect(source).toContain('name="redeemRequiresVerified"');
    expect(repeated(source, "name")).toEqual([]);
  });

  it("gives each element its own id, so aria-describedby points at one help text", () => {
    expect(repeated(source, "id")).toEqual([]);
  });
});

describe("Batas promo on Poin & hadiah (#400 unit 5, #503 review)", () => {
  it("is a field of the programme form, read and saved as whole days", () => {
    const source = readFileSync(PAGE, "utf8");
    expect(source).toContain('name="promoCapDays"');
    const action = readFileSync("src/app/admin/(app)/m/[merchant]/crm/actions.ts", "utf8");
    expect(action).toMatch(/promoCapDays: formData\.has\("promoCapDays"\) \? whole\(formData, "promoCapDays"/);
  });
});

describe("Batas promo bounds (PM CRM on #511)", () => {
  it("takes 7 to 90 whole days, refuses switching the cap off, and leaves it alone when the form does not send it", () => {
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 7 })).not.toThrow();
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 90 })).not.toThrow();
    expect(() => validateProgram({ ...DEFAULT_PROGRAM })).not.toThrow();
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 0 })).toThrow(/Batas promo/);
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 6 })).toThrow(/Batas promo/);
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 91 })).toThrow(/Batas promo/);
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: 7.5 })).toThrow(/Batas promo/);
  });

  it("offers no 'no cap' choice on the promo screen or the programme form", () => {
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/QuickPromo.tsx", "utf8")).not.toMatch(/Tanpa batas promo/);
    expect(readFileSync(PAGE, "utf8")).not.toMatch(/Isi 0/);
  });
});

describe("a stored Batas promo outside 7–90 (QA re-smoke of #511, R2)", () => {
  it("is shown as the nearest allowed value, flagged, so Simpan aturan can save", () => {
    expect(promoCapForForm(0)).toEqual({ days: 7, storedOutside: true });
    expect(promoCapForForm(3)).toEqual({ days: 7, storedOutside: true });
    expect(promoCapForForm(120)).toEqual({ days: 90, storedOutside: true });
    // What the form shows passes the server's own check.
    for (const stored of [0, 3, 120]) expect(() => validateProgram({ ...DEFAULT_PROGRAM, promoCapDays: promoCapForForm(stored).days })).not.toThrow();
  });

  it("leaves a value inside the range as it is, without a note (the reverse case)", () => {
    expect(promoCapForForm(7)).toEqual({ days: 7, storedOutside: false });
    expect(promoCapForForm(30)).toEqual({ days: 30, storedOutside: false });
    expect(promoCapForForm(90)).toEqual({ days: 90, storedOutside: false });
  });

  it("is wired: the field shows the clamped value, the fold opens and the note explains it", () => {
    const page = readFileSync(PAGE, "utf8");
    expect(page).toContain("const cap = promoCapForForm(capDays);");
    expect(page).toContain("defaultValue={cap.days}");
    expect(page).not.toContain("defaultValue={capDays}");
    expect(page).toMatch(/const showAdvanced = advancedOpen\(await searchParams\) \|\| cap\.storedOutside;/);
    expect(page).toMatch(/\{cap\.storedOutside && \(\s*<p id="promo-cap-stored" className="admin-warning">/);
  });
});

describe("stamp card fields (#405 unit 2, decision 4)", () => {
  it("starts a programme in points mode with a 9-stamp card from Rp15.000, matching migration 0091", () => {
    expect(DEFAULT_PROGRAM).toMatchObject({ mode: "points", stampMinSpend: 15_000, stampsPerCard: 9, stampRewardProgramId: null });
  });

  it("takes 3 to 20 stamps per card and a minimum spend of Rp0 to Rp10.000.000, in whole numbers", () => {
    for (const stampsPerCard of [3, 9, 20]) expect(() => validateProgram({ ...DEFAULT_PROGRAM, mode: "stamps", stampsPerCard })).not.toThrow();
    for (const stampMinSpend of [0, 15_000, 10_000_000]) expect(() => validateProgram({ ...DEFAULT_PROGRAM, mode: "stamps", stampMinSpend })).not.toThrow();
    for (const stampsPerCard of [2, 21, 9.5]) expect(() => validateProgram({ ...DEFAULT_PROGRAM, mode: "stamps", stampsPerCard })).toThrow(/Stempel per kartu/);
    for (const stampMinSpend of [-1, 10_000_001, 15_000.5]) expect(() => validateProgram({ ...DEFAULT_PROGRAM, mode: "stamps", stampMinSpend })).toThrow(/Minimal belanja per stempel/);
  });

  it("refuses a mode that is neither points nor stamps", () => {
    expect(() => validateProgram({ ...DEFAULT_PROGRAM, mode: "cashback" as never })).toThrow(/Mode program/);
  });
});

describe("stampsForOrder (#405 unit 3)", () => {
  it("gives one stamp at or above the minimum and none below it, never more than one", () => {
    expect(stampsForOrder(15_000, 15_000)).toBe(1);
    expect(stampsForOrder(14_999, 15_000)).toBe(0);
    expect(stampsForOrder(5_000_000, 15_000)).toBe(1);
  });

  it("gives none for an order that counts nothing, even with no minimum", () => {
    expect(stampsForOrder(0, 0)).toBe(0);
    expect(stampsForOrder(-1, 0)).toBe(0);
    expect(stampsForOrder(1, 0)).toBe(1);
  });
});

describe("the default mode of a new programme (#405 unit 5, PM CRM)", () => {
  it("is stamps for cafes, drinks and bakeries, and points for every other business type", () => {
    const stamps = BUSINESS_TYPES.filter((type) => defaultModeFor(type) === "stamps");
    expect(stamps.sort()).toEqual(["bakery", "cafe", "drinks"]);
    expect(defaultModeFor("restaurant")).toBe("points");
    expect(defaultModeFor("warung")).toBe("points");
    expect(defaultModeFor(null)).toBe("points");
  });
});

describe("where a programme row is first created (#405 unit 5)", () => {
  it("lets the bridge pick the default mode before an order is applied and before any Studio CRM page", () => {
    const bridge = readFileSync("src/server/crm-bridge/index.ts", "utf8");
    const relay = bridge.slice(bridge.indexOf("export async function relayOrderEvents"));
    expect(relay.indexOf("ensureMerchantProgram(")).toBeGreaterThan(0);
    expect(relay.indexOf("ensureMerchantProgram(")).toBeLessThan(relay.indexOf("applyOrderSnapshot("));
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/layout.tsx", "utf8")).toContain("ensureMerchantProgram(");
  });
});

describe("Poin & hadiah offers the stamp card (#405 unit 6)", () => {
  const source = readFileSync(PAGE, "utf8");
  const action = readFileSync("src/app/admin/(app)/m/[merchant]/crm/actions.ts", "utf8");
  /** The opening tag of the input with this name. */
  const inputTag = (name: string) => source.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`, "s"))?.[0] ?? "";

  it("opens with the two modes as radio choices, in PM CRM's words", () => {
    expect(source).toMatch(/name="mode"[\s\S]*?value="stamps"|value="stamps"[\s\S]*?name="mode"/);
    expect(source).toContain("Stempel (beli X gratis 1)");
    expect(source).toContain("Poin (dari nilai belanja)");
  });

  it("asks for the minimum spend, stamps per card and the reward item, and the action saves them with the mode", () => {
    for (const name of ["stampMinSpend", "stampsPerCard", "stampRewardDishId"]) expect(source).toContain(`name="${name}"`);
    expect(action).toMatch(/mode: /);
    expect(action).toMatch(/stampMinSpend: /);
    expect(action).toMatch(/stampsPerCard: /);
    expect(action).toMatch(/stampRewardDishId: /);
    expect(action).toMatch(/dishes: /);
  });

  it("puts no browser 'required' on a field the other mode hides, so Simpan aturan never fails silently (#511 R2)", () => {
    for (const name of ["spendPerPoint", "stampMinSpend", "stampsPerCard"]) {
      expect(inputTag(name), name).not.toBe("");
      expect(inputTag(name), name).not.toMatch(/\brequired\b/);
    }
  });

  it("shows the locked reason with the customer count instead of a switch that would fail", () => {
    expect(source).toMatch(/modeLockedMessage\(/);
    expect(source).toMatch(/modeSwitchState\(/);
  });

  it("never announces that a switch would take customers' points away (PM CRM, 2026-10-20 22:49)", () => {
    expect(source).not.toMatch(/Program diganti sebelum dimulai/);
    expect(source).not.toMatch(/dihapus/);
    expect(source).not.toMatch(/"zero"/);
  });
});

describe("loyalty words by mode (#405 unit 6)", () => {
  it("says stempel in stamp mode and poin in points mode", () => {
    expect(loyaltyWords("stamps")).toMatchObject({ unit: "stempel", title: "Stempel", history: "Riwayat stempel", earn: "Dapat stempel dari pesanan" });
    expect(loyaltyWords("points")).toMatchObject({ unit: "poin", title: "Poin", history: "Riwayat poin", earn: "Dapat dari pesanan" });
  });

  it("shows a card's progress, never more than a full card", () => {
    expect(stampProgress(4, 9)).toBe("Stempel 4 dari 9");
    expect(stampProgress(0, 9)).toBe("Stempel 0 dari 9");
    expect(stampProgress(12, 9)).toBe("Stempel 9 dari 9");
  });

  it("is what the customer page and the points report read", () => {
    const customer = readFileSync("src/app/admin/(app)/m/[merchant]/crm/customers/[customerId]/page.tsx", "utf8");
    const report = readFileSync("src/app/admin/(app)/m/[merchant]/crm/reports/points/page.tsx", "utf8");
    expect(customer).toMatch(/loyaltyWords\(/);
    // "Stempel N dari M" is rendered through StampProgress (tests/crm-stamp-studio.test.ts).
    expect(customer).toMatch(/<StampProgress /);
    expect(report).toMatch(/loyaltyWords\(/);
  });
});

describe("the stamp reward must be on sale (T-31, PM CRM 2026-10-20 22:49)", () => {
  const read = (file: string) => readFileSync(file, "utf8");

  it("disables an item that is Habis or not sold at a branch in the picker, with the reason, and warns when the saved reward runs out", () => {
    const source = read(PAGE);
    expect(source).toMatch(/loadRewardBlocks\(/);
    expect(source).toMatch(/disabled=\{/);
    expect(source).toContain("Hadiah sedang habis");
  });

  it("checks the pick on the server from the same read", () => {
    const action = read("src/app/admin/(app)/m/[merchant]/crm/actions.ts");
    expect(action).toMatch(/unavailableDishes: await loadRewardBlocks\(/);
  });

  it("asks whether the reward is on sale on every path that can fill a card", () => {
    expect(read("src/server/crm-bridge/index.ts")).toMatch(/applyOrderSnapshot\(crmDb\(trx\), snapshot, now, \{ rewardOnSale: stampRewardOnSale\(trx, snapshot\.merchantId, snapshot\.storeId\) \}\)/);
    expect(read("src/server/order/place.ts")).toMatch(/markPhoneVerified\([^)]*stampRewardOnSale\(/);
    expect(read("src/server/order/loyalty.ts")).toMatch(/verified: true, now, rewardOnSale: stampRewardOnSale\(/);
  });
});

describe("Riwayat stempel says stempel and gives stamps no rupiah value (#557 QA S4)", () => {
  const source = readFileSync("src/app/admin/(app)/m/[merchant]/crm/reports/points/page.tsx", "utf8");

  it("words the summary line in the programme's unit", () => {
    expect(source).not.toMatch(/\} poin, ditarik/);
    expect(source).not.toMatch(/Poin beredar tetap/);
    expect(source).toMatch(/\$\{words\.unit\}/);
  });

  it("puts no rupiah value on stamps in circulation", () => {
    expect(source).toMatch(/words\.unit === "stempel"|stampMode/);
  });
});

describe("no leftover poin words or levels on Studio screens in stamp mode (#573 U-B, U-C)", () => {
  const read = (file: string) => readFileSync(file, "utf8");
  const CRM = "src/app/admin/(app)/m/[merchant]/crm";

  it("words the customer page's adjust form in the programme's unit, and hides the level badge and ring in stamp mode", () => {
    const page = read(`${CRM}/customers/[customerId]/page.tsx`);
    expect(page).not.toContain("<summary>Tambah atau kurangi poin</summary>");
    expect(page).not.toContain("<span>Jumlah poin</span>");
    expect(page).toMatch(/Tambah atau kurangi \{words\.unit\}/);
    expect(page).toMatch(/!stampMode && customer\.tier && <span className="crm-chip"/);
    expect(page).toMatch(/\{!stampMode && customer\.tier && \(\s*<Ring/);
  });

  // The live count itself is rendered from the database in tests/crm-stamp-studio.test.ts (#574 review, minor 4).
  it("draws the customer page's stamp line and the list's count through the rendered components", () => {
    expect(read(`${CRM}/customers/[customerId]/page.tsx`)).toMatch(/<StampProgress live=\{liveStamps\}/);
    const list = read(`${CRM}/customers/page.tsx`);
    expect(list).toMatch(/<ListLoyaltyHead stampMode=\{stampMode\}/);
    expect(list).toMatch(/<ListLoyaltyCells stampMode=\{stampMode\}/);
    expect(list).toMatch(/<PanelLoyaltyFacts stampMode=\{stampMode\}/);
  });

  it("names the guest button and the history in the programme's unit on Poin & hadiah", () => {
    const page = read(PAGE);
    expect(page).not.toMatch(/>Riwayat poin</);
    expect(page).not.toContain("atau hadiah yang ditukar dengan poin.</p>");
    expect(page).not.toMatch(/&ldquo;Poin saya&rdquo;/);
    // Follows the mode picked in the form, saved or not (#599).
    expect(page).toContain('<ByMode stamps="Riwayat stempel" points="Riwayat poin" />');
  });

  it("disables a Habis or unsold item in the starter pack's Item lain picker, with the reason (T-31)", () => {
    expect(read(`${CRM}/_lib/starter.ts`)).toMatch(/loadRewardBlocks\(/);
    const ui = read(`${CRM}/_ui/StarterPack.tsx`);
    expect(ui).toMatch(/disabled=\{Boolean\(dish\.blocked\)\}/);
    expect(ui).toMatch(/dish\.blocked \? `\$\{dish\.name\} \(\$\{dish\.blocked\}\)`/);
  });
});

describe("a Studio page reads the programme's mode itself, not after the layout (#575)", () => {
  const read = (file: string) => readFileSync(file, "utf8");
  const CRM = "src/app/admin/(app)/m/[merchant]/crm";

  // The layout creates the row in the business type's mode, but Next.js renders the page beside it,
  // so a page that only reads saw no row on the first visit and drew points (QA #575).
  it.each([`${CRM}/program/page.tsx`, `${CRM}/_lib/starter.ts`, `${CRM}/customers/[customerId]/page.tsx`, `${CRM}/reports/points/page.tsx`])(
    "%s gets the programme from ensureMerchantProgram",
    (file) => {
      const source = read(file);
      expect(source).toMatch(/ensureMerchantProgram\(/);
      expect(source).not.toMatch(/\breadProgram\(/);
      expect(source).not.toMatch(/\bprogramMode\(/);
    },
  );
});

