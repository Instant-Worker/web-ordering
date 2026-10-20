import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { ORDER_STATUS } from "@/components/counter/format";

/**
 * Words the owner reads in Studio, as the PM settled them after the Studio review (19 Oct 2026):
 * "Item menu tidak ditemukan", "Tingkat pilihan", "Jumlah maksimal per item", "Cara pesan", and no
 * promise of a menu table mode that does not exist. Only strings and JSX text are read, not comments,
 * so a note about an old label does not trip it.
 */
const RETIRED: { words: RegExp; instead: string }[] = [
  { words: /Dish tidak ditemukan/i, instead: "Item menu tidak ditemukan" },
  { words: /Kedalaman kustomisasi/i, instead: "Tingkat pilihan" },
  { words: /maksimal per dish/i, instead: "Jumlah maksimal per item" },
  { words: /label per dish/i, instead: "label per item" },
  // Whole words, not phrases: "Pilih minimal satu channel" or `Channel: ${x}` is the same retired word.
  { words: /\bchannels?\b/i, instead: "cara pesan" },
  { words: /\bdish(es)?\b/i, instead: "item menu" },
  { words: /Gagal ke POS/, instead: "Belum masuk POS · perlu dicek" },
  { words: /mode tabel/i, instead: "nothing: the menu editor has no table mode" },
  // PM 19 Okt 2026 (#459, #497): the owner's word, as the guest checkout already says (docs/GLOSSARY.md).
  { words: /service charge/i, instead: "biaya layanan" },
  // QA of #515 (#522): the section on Pembayaran is "Akun Midtrans" (#492); a member is a pelanggan (docs/GLOSSARY.md).
  { words: /payment gateway/i, instead: "Akun Midtrans" },
  { words: /voucher member/i, instead: "voucher pelanggan" },
];

/**
 * Where staff copy lives: Studio's pages and components, the servers whose errors they show, Counter's
 * screens (the cashier reads the same words as the owner), and the `src/lib` modules those screens
 * render text from (report labels, banner link names, printed slips). A new folder of staff copy
 * belongs here; one left out is how "Dish: dihapus" outlived a PR that edited the file beside it.
 */
const ROOTS = [
  "src/app/admin",
  "src/components/admin",
  "src/server",
  "src/components/counter",
  "src/app/counter",
  "src/lib/reports",
  "src/lib/banners",
  "src/lib/printing",
  "src/lib/stores",
];
/**
 * Folders under ROOTS that hold no staff copy, each for its own reason. Add one only with a reason.
 * - src/server/ai: prompts written in English for the model; the merchant never reads them.
 * - src/server/seed: the dev seed's fixtures and its English errors for engineers.
 * - src/server/pos: the ESB adapter's English job notes (`last_error`), read by engineers in the logs.
 */
const NOT_STAFF = ["src/server/ai", "src/server/seed", "src/server/pos"].map((dir) => path.join(dir, path.sep));

function files(target: string): string[] {
  if (statSync(target).isFile()) return [target];
  return readdirSync(target).flatMap((name) => {
    const full = path.join(target, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.tsx?$/.test(name) && !full.endsWith(path.join("db", "types.ts")) ? [full] : [];
  });
}

/** Every string literal, template piece and JSX text in a file, with its line. */
function texts(fileName: string): { line: number; text: string; jsx?: true }[] {
  const file = ts.createSourceFile(fileName, readFileSync(fileName, "utf8"), ts.ScriptTarget.Latest, true);
  const out: { line: number; text: string; jsx?: true }[] = [];
  const visit = (node: ts.Node) => {
    // A module path is not copy, nor a log line for engineers (console, captureServerMessage).
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) return;
    if (ts.isCallExpression(node) && /^(console\.\w+|captureServerMessage)$/.test(node.expression.getText(file))) return;
    // Nor a class name.
    if (ts.isJsxAttribute(node) && node.name.getText(file) === "className") return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      out.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, text: node.text });
    } else if (ts.isJsxText(node) && node.text.trim()) {
      out.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, text: node.text.trim(), jsx: true });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/**
 * Text staff could read. Not copy: a key, column or class name ("channel", "o.channel", "dish-card"),
 * a table alias or SQL ("dishes as d", "WHERE d.merchant_id = "), or a route ("dishes/:id/availability").
 */
function isCopy(text: string): boolean {
  const t = text.trim();
  if (/^[a-z0-9_.:/&=?-]+$/.test(t)) return false;
  if (/^\w+ as \w+$/.test(t) || /\b(SELECT|FROM|WHERE|JOIN|ORDER BY|GROUP BY)\b/.test(text) || /^[a-z]+\.\w+\s*[=<>]/.test(t)) return false;
  if (/^\/?[\w-]+(\/[\w:-]+)+\/?$/.test(t)) return false;
  return true;
}

describe("owner copy in Studio", () => {
  it("uses the PM's words, not the retired ones, in every folder of staff copy (ROOTS)", () => {
    const found: string[] = [];
    for (const fileName of ROOTS.flatMap(files).filter((f) => !NOT_STAFF.some((dir) => f.startsWith(dir)))) {
      for (const { line, text } of texts(fileName)) {
        // A receipt template's variables ("{{channel}}") are names the merchant picks from, not copy.
        const shown = text.replace(/\{\{\w+\}\}/g, "");
        if (!isCopy(shown)) continue;
        for (const { words, instead } of RETIRED) {
          if (words.test(shown)) found.push(`${fileName}:${line}: "${text}" (say ${instead})`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it("shows no launch merchant's name or handle as an example to other merchants", () => {
    const found: string[] = [];
    for (const fileName of ["src/app/admin", "src/components/admin", "src/server/brand", "src/lib/printing/template.ts"].flatMap(files)) {
      for (const { line, text } of texts(fileName)) if (/nostro/i.test(text)) found.push(`${fileName}:${line}: "${text}"`);
    }
    expect(found).toEqual([]);
  });

  // QA of #515 (#522): "order" left on the Studio screens that PR touched. Only these, not every
  // folder: Servana Order is the product's name, "Order ID" is the field staff search in Midtrans's
  // dashboard, and other pages are their own issues.
  it("says pesanan, not order, on Ringkasan, the order page, Pembayaran and the sales CSV", () => {
    const pages = [
      "src/app/admin/(app)/m/[merchant]/page.tsx",
      "src/app/admin/(app)/m/[merchant]/orders/[orderId]/page.tsx",
      "src/app/admin/(app)/m/[merchant]/payments/page.tsx",
      "src/server/reports/export.ts",
    ];
    const found = pages.flatMap((fileName) =>
      texts(fileName)
        .filter(({ text }) => isCopy(text) && /\border\b/i.test(text.replace(/Servana Order|Order ID/g, "")))
        .map(({ line, text }) => `${fileName}:${line}: "${text}"`),
    );
    expect(found).toEqual([]);
  });

  // QA of #533: the guard reads "order-" as a key, so the Pesanan download was still order-….csv. The
  // file name is what the owner sees in their downloads.
  it("names every CSV download in the owner's words", () => {
    const found: string[] = [];
    for (const fileName of files("src/app/admin")) {
      for (const match of readFileSync(fileName, "utf8").matchAll(/csvResponse\(\s*`([^`$]*)/g)) {
        if (/\b(order|orders|sales|report|profit|feedback)\b/i.test(match[1])) found.push(`${fileName}: ${match[1]}`);
      }
    }
    expect(found).toEqual([]);
  });

  it("calls them pesanan on the Pesanan page, as the menu does", () => {
    const page = "src/app/admin/(app)/m/[merchant]/orders/page.tsx";
    // Class names and keys ("reports-order") are not copy.
    const found = texts(page).filter(({ text, jsx }) => (jsx || !/^[a-z0-9-]+$/.test(text)) && /\border\b/i.test(text.replace(/Servana Order/g, "")));
    expect(found).toEqual([]);
  });

  it("calls them pesanan on Laporan, its CSV and Ringkasan too (#519)", () => {
    const files = [
      "src/app/admin/(app)/m/[merchant]/sales/page.tsx",
      "src/app/admin/(app)/m/[merchant]/page.tsx",
      "src/app/admin/(app)/m/[merchant]/_home/PerformanceCard.tsx",
      "src/lib/reports/labels.ts",
      "src/server/reports/export.ts",
    ];
    const found = files.flatMap((fileName) =>
      texts(fileName)
        // Keys and URL paths ("/order/") are not copy, but JSX text is, even one word ("· 1 order", review of #528).
        .filter(({ text, jsx }) => (jsx || !/^[a-z0-9-]+$/.test(text)) && !text.startsWith("/") && /\border\b/i.test(text.replace(/Servana Order/g, "")))
        .map(({ line, text }) => `${fileName}:${line}: "${text}"`),
    );
    expect(found).toEqual([]);
  });

  it("says a pos_failed order is not in the POS yet, without promising a retry that does not happen", () => {
    // pos_failed is written once the push job is dead (src/server/pos/jobs.ts): nothing retries it by itself.
    expect(ORDER_STATUS.pos_failed.label).toBe("Belum masuk POS · perlu dicek");
    expect(ORDER_STATUS.pos_failed.label).not.toMatch(/otomatis/);
  });
});
