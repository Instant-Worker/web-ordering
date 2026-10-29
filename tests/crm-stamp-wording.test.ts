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
    expect(page).toContain("<strong>Mulai program {words.unit}</strong>");
    expect(page).toContain("<h2>{words.title}</h2>");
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
    expect(css).toMatch(/form:has\(input\[name="mode"\]\[value="stamps"\]:checked\) \.crm-points-only,\s*form:has\(input\[name="mode"\]\[value="points"\]:checked\) \.crm-stamps-only,[\s\S]*?\{\s*display: none;/);
    expect(page).toMatch(/function ByMode[\s\S]*className="crm-stamps-only"[\s\S]*className="crm-points-only"/);
  });

  it("says stempel or poin on the save button, the guest button and the help text, never poin alone", () => {
    // One whole label per mode: a loose word beside the button's flex gap read "program  stempel" (PM CRM on #601).
    expect(page).toContain('<ByMode stamps="Simpan dan mulai program stempel" points="Simpan dan mulai program poin" />');
    expect(page).toContain('const guestButton = <ByMode stamps="Stempel saya" points="Poin saya" />;');
    expect(page).toContain('seperti <ByMode stamps="stempel" points="poin" /> akan hangus');
  });

  it("keeps point value and level window to points mode, without a browser check while hidden", () => {
    expect(page).toMatch(/<label className="crm-points-only">\s*<span>Perkiraan nilai 1 poin/);
    expect(page).toMatch(/<label className="crm-points-only">\s*<span>Level dihitung dari belanja/);
    expect(page).toContain('<input name="pointValue" inputMode="numeric" defaultValue={program.pointValue} />');
  });

  it("has no levels under Hadiah lainnya for a stamp card, saved or only picked (#599)", () => {
    expect(page).toContain('<ByMode stamps="Kartu gosok" points="Level pelanggan dan kartu gosok" />');
    expect(page).toContain('<section className="crm-section crm-points-only" aria-labelledby="judul-level">');
    expect(page).toContain('<ByMode stamps="Riwayat stempel" points="Riwayat poin" />');
    // The mode CSS reaches past the rules form, on this page only.
    expect(page).toContain('<div className="crm-program-page">');
    expect(css).toMatch(/\.crm-program-page:has\(input\[name="mode"\]\[value="stamps"\]:checked\) \.crm-points-only,/);
    expect(css).toMatch(/\.crm-program-page \{\s*display: contents;/);
  });

  it("says where more points rewards are made, now that \"Tambah hadiah\" adds the first (#558)", () => {
    expect(page).toMatch(/className="admin-muted crm-points-only">\s*Hadiah tambahan yang ditukar dengan poin dibuat di <Link href=\{`\$\{base\}\/vouchers`\}>Voucher<\/Link>/);
  });
});

describe("customer list and detail in stamp mode (#579 item 2)", () => {
  it("drops the Level tertinggi chip and names the history link in stempel", () => {
    const list = read(`${CRM_UI}/customers/page.tsx`);
    expect(list).toContain("const filters = customerFiltersFor(program.mode);");
    expect(list).toContain("mode={program.mode}");
    expect(read(`${CRM_UI}/_ui/TabPages.tsx`)).toContain("crmTabs(crmBase, mode)");
  });

  it("says stempel hangus when erasing a stamp customer's data", () => {
    expect(read(`${CRM_UI}/customers/[customerId]/page.tsx`)).toContain("unit={words.unit}");
    expect(read(`${CRM_UI}/_ui/ErasePanel.tsx`)).toContain("{unit} hangus, voucher dibatalkan.");
  });
});

describe("Kirim pesan after #593's smoke (#599)", () => {
  const page = read(`${CRM_UI}/messages/page.tsx`);

  it("does not offer the Poin mau hangus and Naik level texts for a stamp card", () => {
    const hidden = /^auto\.(points_expiring|tier_upgraded)\./;
    expect(page).toContain("const STAMP_HIDDEN_TEXTS = /^auto\\.(points_expiring|tier_upgraded)\\./;");
    expect(page).toContain('crmProgram.mode === "stamps" ? allStyleTexts.filter((t) => !STAMP_HIDDEN_TEXTS.test(t.key)) : allStyleTexts');
    expect(["auto.points_expiring.santai", "auto.tier_upgraded.formal"].every((k) => hidden.test(k))).toBe(true);
    expect(["auto.first_order.santai", "promo.loyal.santai"].some((k) => hidden.test(k))).toBe(false);
  });

  it("shows no comparison for a promo nobody was held back from, and a Kedaluwarsa row", () => {
    expect(page).toMatch(/if \(report\.holdout\.customers === 0\) \{[\s\S]*Tanpa kelompok pembanding/);
    // The rows are built per channel since PM CRM on #673 (campaignMeterRows).
    expect(page).toContain("campaignMeterRows(campaign.channel, c)");
    const status = read(`${CRM_UI}/_lib/campaign-status.ts`);
    expect(status).toContain('{ key: "expired", label: "Kedaluwarsa, tidak dikirim", value: c.expired }');
    expect(status).toContain("value: c.suppressed - c.expired");
    expect(page).toContain("`Tidak diukur: di bawah ${HOLDOUT_MIN_GROUP} penerima, semua dikirimi`");
  });
});

describe("no points words for a stamp card anywhere in Studio's CRM (#602, #601 sweep)", () => {
  it("names the empty Daftar pelanggan with stempel (#602)", () => {
    const page = read(`${CRM_UI}/customers/page.tsx`);
    expect(page).toContain('`Tamu terdaftar otomatis saat memasukkan no. HP untuk mengumpulkan ${stampMode ? "stempel" : "poin"}, di menu QR atau di kasir.`');
    expect(page).toContain('{stampMode ? "Mulai program stempel" : "Mulai program poin"}');
  });

  it("names the Hari ini start card with the merchant's mode", () => {
    const card = read("src/app/admin/(app)/m/[merchant]/_home/CustomersCard.tsx");
    expect(card).toContain('const unit = loyalty.mode === "stamps" ? "stempel" : "poin";');
    expect(card).toContain('<h2 id="pelanggan-mulai">Mulai program {unit}</h2>');
    expect(card).toContain("Tamu yang mengisi nomor HP saat pesan mengumpulkan {unit} dan bisa ditukar dengan hadiah.");
  });

  it("offers no points trade, levels, points rule or points prize to a stamp card, keeping saved values", () => {
    const vouchers = read(`${CRM_UI}/vouchers/page.tsx`);
    expect(vouchers).toContain('<input type="hidden" name="pointsCost" value={p?.pointsCost ?? ""} />');
    expect(vouchers).toContain("{!stamps && p.pointsCost !== null");
    const segments = read(`${CRM_UI}/segments/page.tsx`);
    expect(segments).toContain('<input type="hidden" name="minPoints" value={num(r.minPoints)} />');
    expect(segments).toContain('r.tierIds?.map((id) => <input key={id} type="hidden" name="tierIds" value={id} />)');
    const win = read(`${CRM_UI}/win-campaigns/page.tsx`);
    expect(win).toContain('{(!stamps || c?.prizeType === "points") && <option value="points">Poin</option>}');
  });

  it("names the member report and its CSV in stempel, without levels", async () => {
    const report = read(`${CRM_UI}/reports/page.tsx`);
    expect(report).toContain('const sortLabel = (key: MemberSort) => (key === "points" ? words.title : SORT_LABELS[key]);');
    expect(report).toContain("<legend>Saldo {words.unit}</legend>");
    expect(report).toContain('{!stamps && sortHeader("tier", "crm-hide-sm")}');
    const route = read(`${CRM_UI}/reports/export/route.ts`);
    // The route takes its columns from the helper; tests/crm-member-report.test.ts runs the real CSV
    // through the same helper for both modes (Hermes on #604).
    expect(route).toContain("...loyaltyExportColumns(program.mode) };");
    const { loyaltyExportColumns } = await import("@/server/crm/member-report");
    expect(loyaltyExportColumns("stamps")).toMatchObject({ unitTitle: "Stempel", levels: false });
    expect(loyaltyExportColumns("points")).toMatchObject({ unitTitle: "Poin", levels: true });
    // The ledger's kinds in the programme's words (Hermes on #604).
    expect(loyaltyExportColumns("stamps").kindLabels.earn).toBe("Dapat stempel dari pesanan");
    expect(loyaltyExportColumns("points").kindLabels.earn).toBe("Dapat dari pesanan");
    expect(read(`${CRM_UI}/reports/points/page.tsx`)).toContain('const kindLabel = ledgerLabels(program?.mode ?? "points");');
    expect(read(`${CRM_UI}/customers/[customerId]/page.tsx`)).toContain("{ledgerLabels(mode)[entry.kind] ?? entry.kind}");
  });

  it("offers no points-only triggers or variables in Kirim pesan for a stamp card", () => {
    const messages = read(`${CRM_UI}/messages/page.tsx`);
    expect(messages).toContain('AUTOMATION_TRIGGERS.filter((t) => crmProgram.mode !== "stamps" || !POINTS_ONLY_TRIGGERS.has(t.key))');
    expect(messages).toContain("variables={stamps ? STAMP_TEMPLATE_VARIABLES : TEMPLATE_VARIABLES}");
    expect(messages).toContain("<option value=\"transactional\">{accountPurposeLabel(stamps)}</option>");
    expect(read(`${CRM_UI}/_ui/TemplateEditor.tsx`)).toContain('placeholder="Contoh: ajak pelanggan yang lama tidak datang untuk mampir minggu ini"');
  });

  it("names account messages in the programme's words (QA R2 of #601)", async () => {
    const { accountPurposeLabel } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/format");
    expect(accountPurposeLabel(true)).toBe("Info akun (stempel, terima kasih)");
    expect(accountPurposeLabel(false)).toBe("Info akun (poin, level, terima kasih)");
  });

  it("shows no points reminder card for a stamp card on Hari ini", () => {
    expect(read(`${CRM_UI}/_lib/suggestions.ts`)).toContain("} else if (!promoKind && mayRemind && !stamps) {");
  });

  it("says stempel in a stamp card's test-order hint on the guest checkout", () => {
    const checkout = read("src/components/ordering/CheckoutExperience.tsx");
    expect(checkout).toMatch(/\? stampMode\s*\? copy\.testPhoneHintStamps\s*: copy\.testPhoneHint/);
  });
});
