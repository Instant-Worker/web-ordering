import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PRINTER_ERROR_CODES } from "@/lib/printing/errors";
import { conformanceBlocks, ruler } from "@/lib/printing/conformance";
import { encodeEscPos } from "@/lib/printing/escpos";
import { columnsFor, smallColumnsFor } from "@/lib/printing/layout";

/*
 * KSR-10: the conformance sheet and the docs that describe the printers. The sheet's bytes are pinned: a
 * change to the sheet or to the encoder changes the hash, and the new sheet then has to be printed again on
 * the real printers in docs/qa/kesesuaian-printer.md before the hash is updated.
 */

const input = (paperWidthMm: 58 | 80) => ({
  paperWidthMm,
  deviceCode: "POS-01",
  printerName: "Bawaan",
  driver: "sunmi" as const,
  connection: "sunmi_builtin" as const,
  stations: [],
  printedAt: "08/11/2026 10.00",
});

const sha = (paperWidthMm: 58 | 80) => createHash("sha256").update(encodeEscPos(conformanceBlocks(input(paperWidthMm)), { paperWidthMm })).digest("hex");

describe("conformance sheet", () => {
  it.each([58, 80] as const)("has rulers exactly as wide as the line on %i mm paper", (paper) => {
    const rulers = conformanceBlocks(input(paper)).flatMap((b) => (b.type === "text" && /^[0-9]{10,}$/.test(b.text) ? [b] : []));
    expect(rulers.map((b) => b.text.length).sort()).toEqual([smallColumnsFor(paper), columnsFor(paper)].sort());
    expect(ruler(7)).toBe("1234567");
  });

  it("covers every section the QA procedure names", () => {
    const text = conformanceBlocks(input(58)).map((b) => (b.type === "text" ? b.text : b.type)).join("\n");
    for (const section of ["1. LEBAR", "2. GAYA", "3.", "4.", "5.", "6.", "7."]) expect(text).toContain(section);
    expect(conformanceBlocks(input(58)).map((b) => b.type)).toEqual(expect.arrayContaining(["rule", "qr", "image"]));
  });

  it("does not change by accident (golden hash; reprint on the real printers when it changes)", () => {
    expect({ 58: sha(58), 80: sha(80) }).toEqual({
      58: "3b004ccf772d5fb1ef38fbce456015bc6abfd78624d533799b8960c1a83d1392",
      80: "f962a707dd3c07246aa88a21fbd77a0c02da44e2630b1122811e5e2977b338db",
    });
  });
});

describe("docs/COUNTER_PRINTING.md", () => {
  const doc = readFileSync("docs/COUNTER_PRINTING.md", "utf8");

  it("maps every status to a code errors.ts knows", () => {
    const mapping = doc.slice(doc.indexOf("## Mapping to `errors.ts`"), doc.indexOf("## SDK files and licences"));
    const used = new Set<string>();
    for (const row of mapping.split("\n").filter((l) => l.startsWith("|"))) {
      const last = row.split("|").filter((c) => c.trim()).pop() ?? "";
      const code = /^\s*`([a-z_]+)`\s*$/.exec(last);
      if (code) used.add(code[1]);
    }
    const allowed = new Set<string>([...PRINTER_ERROR_CODES, "failed", "uncertain", "printed"]);
    expect([...used].filter((c) => !allowed.has(c))).toEqual([]);
    expect(used.size).toBeGreaterThan(10);
  });

  it("names the code a cashier sees when no printer serves a job", () => {
    expect(doc).toContain("`no_printer`");
  });
});
