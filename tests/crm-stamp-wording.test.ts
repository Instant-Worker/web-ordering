import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A stamp programme reads Stempel everywhere in Studio, with no levels (#587 items 4 and 7, #588,
 * #579 item 2). The program form follows the mode picked in it, saved or not, through CSS.
 */
const ROOT = process.cwd();
const CRM_UI = "src/app/admin/(app)/m/[merchant]/crm";
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

describe("Ringkasan follows the programme's mode (#587 item 4, #588)", () => {
  const page = read(`${CRM_UI}/page.tsx`);

  it("names the badge, the empty card and the details card with the mode's word", () => {
    expect(page).toContain("const words = loyaltyWords(mode);");
    expect(page).toMatch(/\{words\.title\}\{" "\}\s*<span className="crm-status"/);
    expect(page).not.toMatch(/>\s*Poin\{" "\}/);
    expect(page).not.toContain("Mulai program poin");
    expect(page).not.toContain("<h2>Poin</h2>");
  });

  it("reads the mode even before the programme is saved, and drops levels and poin beredar for stamps", () => {
    expect(page).toContain("await ensureMerchantProgram(getDb(), access.merchantId)");
    expect(page).toContain("monthCards(month, mode)");
    expect(page).toContain("stampMode ? null : levelsLine(overview.tiers)");
  });
});

describe("Poin & hadiah follows the mode picked in the form (#587 items 4 and 7, #588)", () => {
  const page = read(`${CRM_UI}/program/page.tsx`);
  const css = read(`${CRM_UI}/crm.css`);

  it("hides the other mode's words with the same rule that hides its fields", () => {
    expect(css).toMatch(/form:has\(input\[name="mode"\]\[value="stamps"\]:checked\) \.crm-points-only,\s*form:has\(input\[name="mode"\]\[value="points"\]:checked\) \.crm-stamps-only \{\s*display: none;/);
    expect(page).toMatch(/function ByMode[\s\S]*className="crm-stamps-only"[\s\S]*className="crm-points-only"/);
  });

  it("says stempel or poin on the save button, the guest button and the help text, never poin alone", () => {
    expect(page).toMatch(/Simpan dan mulai program <ByMode stamps="stempel" points="poin" \/>/);
    expect(page).not.toContain('"Simpan dan mulai program poin"');
    expect(page).toContain('const guestButton = <ByMode stamps="Stempel saya" points="Poin saya" />;');
    expect(page).not.toMatch(/program\.mode === "stamps" \? "Stempel saya"/);
    expect(page).toContain('seperti <ByMode stamps="stempel" points="poin" /> akan hangus');
  });

  it("keeps point value and level window to points mode, without a browser check while hidden", () => {
    expect(page).toMatch(/<label className="crm-points-only">\s*<span>Perkiraan nilai 1 poin/);
    expect(page).toMatch(/<label className="crm-points-only">\s*<span>Level dihitung dari belanja/);
    expect(page).not.toMatch(/name="pointValue"[^/]*required/);
  });

  it("has no levels under Hadiah lainnya for a stamp card", () => {
    expect(page).toContain('{stampMode ? "Kartu gosok" : "Level pelanggan dan kartu gosok"}');
    expect(page).toMatch(/\{!stampMode && \(\s*<section className="crm-section" aria-labelledby="judul-level">/);
  });

  it("says where a points reward is made, until points mode has its own field (#558)", () => {
    expect(page).toMatch(/className="admin-muted crm-points-only">\s*Hadiah yang ditukar dengan poin dibuat di <Link href=\{`\$\{base\}\/vouchers`\}>Voucher<\/Link>/);
  });
});

describe("customer list and detail in stamp mode (#579 item 2)", () => {
  it("drops the Level tertinggi chip and names the history link in stempel", () => {
    const list = read(`${CRM_UI}/customers/page.tsx`);
    expect(list).toContain('CUSTOMER_FILTERS.filter((f) => !(stampMode && f.key === "top_level"))');
    expect(list).not.toContain("CUSTOMER_FILTERS.map(");
    expect(list).toContain("mode={program.mode}");
    expect(read(`${CRM_UI}/_ui/TabPages.tsx`)).toContain("crmTabs(crmBase, mode)");
  });

  it("says stempel hangus when erasing a stamp customer's data", () => {
    const detail = read(`${CRM_UI}/customers/[customerId]/page.tsx`);
    expect(detail).toContain("{words.unit} hangus, voucher dibatalkan.");
    expect(detail).not.toContain("poin hangus, voucher dibatalkan");
  });
});
