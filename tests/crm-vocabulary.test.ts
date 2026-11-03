import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { ledgerLabels } from "@/server/crm/labels";
import { SEGMENT_PRESETS } from "@/server/crm/segments";

vi.mock("server-only", () => ({}));

/**
 * Spec §5 of #400: the CRM screens speak the owner's words. This guard reads the text a CRM page can
 * show (JSX text, and string literals outside imports, class names, links and other non-visible
 * attributes) and refuses the retired words. Code names (`tierId`, `segments`) are not text and pass.
 */

const ROOTS = ["src/app/admin/(app)/m/[merchant]/crm", "src/app/admin/(app)/m/[merchant]/saran-tambahan"];
/**
 * The Studio home page and its CRM cards (QA smoke of #511: "Order" and "Rata-rata per order" on the
 * cards; QA re-smoke R3: "hanya order yang sudah dibayar" under Ringkasan).
 */
const HOME_CARDS = [
  "src/app/admin/(app)/m/[merchant]/page.tsx",
  "src/app/admin/(app)/m/[merchant]/_home/PerformanceCard.tsx",
  "src/app/admin/(app)/m/[merchant]/_home/CustomersCard.tsx",
];
/**
 * Server folders whose refusals reach a CRM page as the form's error. Only those messages are read
 * there (the text of `new CrmError(…)` and the like): the rest is SQL, column names and placeholders.
 */
const SERVER_ROOTS = ["src/server/crm", "src/server/feedback"];
const REFUSAL = /^new (CrmError|FeedbackError|InputError)\b/;

const RETIRED: { word: RegExp; use: string }[] = [
  { word: /\bloyalti\b/i, use: "Pelanggan" },
  { word: /\bmember\b/i, use: "pelanggan (terdaftar)" },
  { word: /\btiers?\b/i, use: "level" },
  { word: /\bpengali\b/i, use: "poin berlipat" },
  { word: /\bsegmen\b/i, use: "kelompok pelanggan" },
  { word: /\btemplate\b/i, use: "isi pesan" },
  { word: /\bkampanye\b/i, use: "kirim promo" },
  { word: /\botomasi\b/i, use: "pesan otomatis" },
  { word: /\bpemicu\b/i, use: "dikirim saat" },
  { word: /\bgrup pembanding\b/i, use: "Ukur hasilnya" },
  { word: /\bhadiah order\b/i, use: "Kartu gosok & hadiah" },
  { word: /\bfeedback\b/i, use: "Penilaian tamu" },
  { word: /\bizin promo\b/i, use: "Mau terima promo" },
  { word: /\bchannel\b/i, use: "cara pesan" },
  { word: /\btoko\b/i, use: "cabang" },
  { word: /\bantre\b/i, use: "Menunggu dikirim" },
  // docs/GLOSSARY.md: Studio says "pesanan" (QA smoke of #511).
  { word: /\border\b/i, use: "pesanan" },
];

/** Attributes whose value a person never reads. `data-label` is read: home.css shows it as a table cell's label on a phone. */
const HIDDEN_ATTRIBUTES =
  /^(href|className|name|id|htmlFor|key|value|type|method|action|form|role|src|target|rel|autoComplete|inputMode|pattern|defaultValue|aria-(controls|describedby|labelledby|current)|data-(?!label$).*)$/;

const COMPARISONS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.InKeyword,
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return files(full);
    return /\.tsx?$/.test(entry) ? [full] : [];
  });
}

function hidden(node: ts.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) return true;
    if (ts.isJsxAttribute(p)) return HIDDEN_ATTRIBUTES.test(p.name.getText());
    // Comparisons and keys: `x === "tier"`, `{ member: … }`, `obj["tier"]`, `case "x":`.
    if (ts.isBinaryExpression(p) && COMPARISONS.has(p.operatorToken.kind)) return true;
    if (ts.isElementAccessExpression(p) || ts.isCaseClause(p) || ts.isLiteralTypeNode(p)) return true;
    if ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p)) && p.name === node) return true;
    // Form field names: text(formData, "channel").
    if (ts.isCallExpression(p) && p.arguments.some((arg) => arg.getText() === "formData")) return p.arguments.indexOf(node as ts.Expression) === 1;
    if (ts.isCallExpression(p) && /\b(revalidatePath|redirect|get|has|set|append|startsWith|includes|sortHeader)$/.test(p.expression.getText())) return true;
    if (ts.isJsxExpression(p) || ts.isJsxElement(p) || ts.isVariableDeclaration(p) || ts.isReturnStatement(p)) return false;
  }
  return false;
}

/**
 * Inside the message of a refusal that Studio shows: `new CrmError("…")`, or the `reason` of a
 * refusal returned instead of thrown (`checkVoucher`), which guests read verbatim (review of #503).
 */
function refusal(node: ts.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isPropertyAssignment(p) && p.name.getText() === "reason") return p.initializer.getStart() <= node.getStart() && node.getEnd() <= p.initializer.getEnd();
    if (ts.isNewExpression(p))
      return (
        REFUSAL.test(p.getText()) && p.arguments?.[0] !== undefined && p.arguments[0].getStart() <= node.getStart() && node.getEnd() <= p.arguments[0].getEnd()
      );
    if (ts.isBlock(p) || ts.isSourceFile(p)) return false;
  }
  return false;
}

function visibleText(file: string, onlyRefusals = false): { line: number; text: string }[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { line: number; text: string }[] = [];
  const visit = (node: ts.Node) => {
    let text: string | null = null;
    if (ts.isJsxText(node)) text = node.getText();
    else if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      // Paths and links: one word with a slash, such as `${base}/crm/feedback`.
      if (onlyRefusals ? refusal(node) : !hidden(node) && !/^[^\s]*\/[^\s]*$/.test(node.getText())) text = node.getText();
    }
    if (text?.trim()) found.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("CRM screen vocabulary (#400, spec §5)", () => {
  it("shows none of the retired words on a CRM page", () => {
    const hits: string[] = [];
    for (const root of [...ROOTS, ...HOME_CARDS, ...SERVER_ROOTS]) {
      for (const file of statSync(root).isDirectory() ? files(root) : [root]) {
        for (const { line, text } of visibleText(file, SERVER_ROOTS.includes(root))) {
          // The owner's label for a disconnected number, word for word from the design (D13, 3 Nov): only that phrase is exempt.
          const shown = text.replace("Nomor WhatsApp toko terputus", "");
          for (const { word, use } of RETIRED) {
            if (word.test(shown)) hits.push(`${path.relative(".", file)}:${line} "${text.trim().slice(0, 80)}" → ${use}`);
          }
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("catches a retired word in a page's text", () => {
    const sample = path.join("tests", "fixtures", "crm-vocabulary-sample.tsx");
    const texts = visibleText(sample).map((t) => t.text);
    expect(texts.some((t) => /member/.test(t))).toBe(true);
    expect(texts.some((t) => /tierId/.test(t))).toBe(false);
  });

  it("reads a server refusal's message, not its SQL or keys", () => {
    const sample = path.join("tests", "fixtures", "crm-vocabulary-server-sample.ts");
    const texts = visibleText(sample, true).map((t) => t.text);
    expect(texts).toEqual(['"Segmen tidak ditemukan."', "`Tier ${", "} sudah ada.`", '"Voucher ini khusus tier yang lebih tinggi."']);
  });
});

describe("ready-made segment names (QA smoke of #511)", () => {
  it("use the owner's words too: they are shown on Kelompok pelanggan", () => {
    const hits = SEGMENT_PRESETS.flatMap((preset) =>
      [preset.name, preset.description].flatMap((text) => RETIRED.filter(({ word }) => word.test(text)).map(({ use }) => `${preset.key}: "${text}" → ${use}`)),
    );
    expect(hits).toEqual([]);
  });
});

describe("point transaction names (QA smoke of #511)", () => {
  it("use the owner's words: they are shown on Laporan poin, a customer's page and the CSV export", () => {
    const hits = ["points", "stamps"].flatMap((mode) => Object.entries(ledgerLabels(mode))).flatMap(([kind, text]) =>
      RETIRED.filter(({ word }) => word.test(text)).map(({ use }) => `${kind}: "${text}" → ${use}`),
    );
    expect(hits).toEqual([]);
  });
});

describe("a table cell's mobile label (QA smoke of #511)", () => {
  it("is read as text, so a retired word in data-label is caught", () => {
    const sample = path.join("tests", "fixtures", "crm-vocabulary-sample.tsx");
    const texts = visibleText(sample).map((t) => t.text);
    expect(texts).toContain('"Order"');
    expect(texts.some((t) => /crm-num/.test(t))).toBe(false);
  });
});
