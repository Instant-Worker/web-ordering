import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { DOCUMENT_LANG } from "@/lib/document-lang";

/* Chrome offered to translate the Order page because the root layout said lang="en". Every page is Indonesian. */

const roots = globSync("src/app/**/{layout,global-error}.tsx").filter((f) => /<html[\s>]/.test(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")));

describe("the html lang of every root layout", () => {
  it("is Indonesian", () => {
    expect(DOCUMENT_LANG).toBe("id");
  });

  it("finds the root layout and the global error screen", () => {
    expect(roots.map((f) => f.replace(/\\/g, "/")).sort()).toEqual(["src/app/global-error.tsx", "src/app/layout.tsx"]);
  });

  it.each(roots)("%s sets lang from DOCUMENT_LANG, never a literal other than id", (file) => {
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/<html lang=\{DOCUMENT_LANG\}/);
    expect(src).not.toMatch(/<html[^>]*lang="(?!id")/);
  });
});
