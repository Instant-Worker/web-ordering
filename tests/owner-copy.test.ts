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
  { words: /^Channel$|Channel tidak dikenal|Semua channel|Channel teratas|Simpan channel/, instead: "Cara pesan" },
  { words: /Gagal ke POS/, instead: "Belum masuk POS · perlu dicek" },
  { words: /mode tabel/i, instead: "nothing: the menu editor has no table mode" },
];

const ROOTS = ["src/app/admin", "src/components/admin", "src/server", "src/components/counter/format.ts", "src/lib/reports"];

function files(target: string): string[] {
  if (statSync(target).isFile()) return [target];
  return readdirSync(target).flatMap((name) => {
    const full = path.join(target, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.tsx?$/.test(name) && !full.endsWith(path.join("db", "types.ts")) ? [full] : [];
  });
}

/** Every string literal, template piece and JSX text in a file, with its line. */
function texts(fileName: string): { line: number; text: string }[] {
  const file = ts.createSourceFile(fileName, readFileSync(fileName, "utf8"), ts.ScriptTarget.Latest, true);
  const out: { line: number; text: string }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      out.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, text: node.text });
    } else if (ts.isJsxText(node) && node.text.trim()) {
      out.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, text: node.text.trim() });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

describe("owner copy in Studio", () => {
  it("uses the PM's words, not the retired ones", () => {
    const found: string[] = [];
    for (const fileName of ROOTS.flatMap(files)) {
      for (const { line, text } of texts(fileName)) {
        for (const { words, instead } of RETIRED) {
          if (words.test(text)) found.push(`${fileName}:${line}: "${text}" (say ${instead})`);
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

  it("calls them pesanan on the Pesanan page, as the menu does", () => {
    const page = "src/app/admin/(app)/m/[merchant]/orders/page.tsx";
    // Class names and keys ("reports-order") are not copy.
    const found = texts(page).filter(({ text }) => !/^[a-z0-9-]+$/.test(text) && /\border\b/i.test(text.replace(/Servana Order/g, "")));
    expect(found).toEqual([]);
  });

  it("says a pos_failed order is not in the POS yet, without promising a retry that does not happen", () => {
    // pos_failed is written once the push job is dead (src/server/pos/jobs.ts): nothing retries it by itself.
    expect(ORDER_STATUS.pos_failed.label).toBe("Belum masuk POS · perlu dicek");
    expect(ORDER_STATUS.pos_failed.label).not.toMatch(/otomatis/);
  });
});
