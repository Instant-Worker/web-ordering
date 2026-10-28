import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rewardSentence } from "@/lib/crm/reward-sentence";
import { whatsAppRuns } from "@/lib/crm/whatsapp-text";

/*
 * #555 review (minor 1): the Kirim promo and suggestion previews show {{hadiah}} the way WhatsApp
 * does, with the code in bold, through the same helper as the Isi pesan editor.
 */

const CRM = "src/app/admin/(app)/m/[merchant]/crm";
const read = (path: string) => readFileSync(path, "utf8");

describe("WhatsApp bold in a preview", () => {
  it("splits *x* into a bold run, as WhatsApp shows it", () => {
    expect(whatsAppRuns("Gunakan kode *K7PQ* untuk potongan")).toEqual([
      { text: "Gunakan kode ", bold: false },
      { text: "K7PQ", bold: true },
      { text: " untuk potongan", bold: false },
    ]);
  });

  it("leaves a lone asterisk and an asterisk across lines as written", () => {
    expect(whatsAppRuns("5* hotel")).toEqual([{ text: "5* hotel", bold: false }]);
    expect(whatsAppRuns("*a\nb*")).toEqual([{ text: "*a\nb*", bold: false }]);
    expect(whatsAppRuns("")).toEqual([]);
  });

  it("bolds the reward code the guest gets on WhatsApp", () => {
    const program = { name: "", discountType: "amount" as const, value: 10_000, maxDiscount: null, minSpend: 50_000 };
    const runs = whatsAppRuns(rewardSentence(program, { code: "K7PQ", expiresAt: new Date("2026-10-31T10:00:00Z") }, { bold: true }));
    expect(runs.filter((r) => r.bold).map((r) => r.text)).toEqual(["K7PQ"]);
  });

  it("is what the promo screen, the suggestion sheet and the editor render, with the WhatsApp reward", () => {
    const quick = read(`${CRM}/_ui/QuickPromo.tsx`);
    // Bold on WhatsApp; email shows the code on its code card instead (#605).
    expect(quick).toMatch(/voucherVariables\([^;]*\{ bold: !email \}\)/);
    expect(quick).toContain("<WhatsAppFilled parts={preview} />");
    expect(read(`${CRM}/_lib/suggestions.ts`)).toMatch(/voucherVariables\([^;]*\{ bold: true \},?\s*\)/);
    expect(read(`${CRM}/_ui/ReadySuggestions.tsx`)).toContain("<WhatsAppFilled parts={chosen.parts} />");
    expect(read(`${CRM}/_ui/StyleTextEditor.tsx`)).toContain("whatsAppRuns");
  });
});

describe("Kirim promo's preview: bold across a filled code, lines kept (#599 S4)", async () => {
  const { whatsAppSegments } = await import("@/lib/crm/whatsapp-text");

  it("bolds *{{kode_voucher}}* as one run and keeps which part was filled", () => {
    const parts = [
      { text: "Pakai kode *", filled: false },
      { text: "••••••", filled: true },
      { text: "* di kasir ya.\nBerlaku sampai ", filled: false },
      { text: "4 November 2026", filled: true },
      { text: ".", filled: false },
    ];
    expect(whatsAppSegments(parts)).toEqual([
      { text: "Pakai kode ", bold: false, filled: false },
      { text: "••••••", bold: true, filled: true },
      { text: " di kasir ya.\nBerlaku sampai ", bold: false, filled: false },
      { text: "4 November 2026", bold: false, filled: true },
      { text: ".", bold: false, filled: false },
    ]);
  });

  it("leaves a lone star and a star pair across lines as written, as whatsAppRuns does", () => {
    expect(whatsAppSegments([{ text: "5 * 2", filled: false }])).toEqual([{ text: "5 * 2", bold: false, filled: false }]);
    expect(whatsAppSegments([{ text: "*a\nb*", filled: false }])).toEqual([{ text: "*a\nb*", bold: false, filled: false }]);
  });

  it("renders a starred code bold, with no star left, on every filled preview (Hermes on #600)", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { WhatsAppFilled } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/WhatsAppText");
    const parts = [
      { text: "Pakai kode *", filled: false },
      { text: "••••••", filled: true },
      { text: "* ya.", filled: false },
    ];
    const html = renderToStaticMarkup(createElement(WhatsAppFilled, { parts }));
    expect(html).toBe("<span>Pakai kode </span><mark><strong>••••••</strong></mark><span> ya.</span>");
    expect(html).not.toContain("*");
  });

  it("is what the preview renders, with its lines kept", () => {
    const quick = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/QuickPromo.tsx", "utf8");
    expect(quick).toContain("<WhatsAppFilled parts={preview} />");
    const css = readFileSync("src/app/admin/(app)/m/[merchant]/crm/crm.css", "utf8");
    expect(css).toMatch(/\.crm-sheet-bubble \{[^}]*white-space: pre-line/);
  });
});
