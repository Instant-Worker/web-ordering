import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * AI never applies (ORD2-09, plan decision 2): code under src/server/ai may save a suggestion and nothing else.
 * It must not import what writes the menu in bulk. A person applies a suggestion from the review screen.
 */
const FORBIDDEN = /bulk\/service|bulk\/undo|\bapplyBulk\b|\bundoBulkBatch\b|\bwriteRows\b|bulk\/actions/;

export function forbiddenUse(source: string): string | null {
  return FORBIDDEN.exec(source)?.[0] ?? null;
}

async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await files(full)));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("AI code cannot apply a bulk menu edit", () => {
  it("catches each way in (this guard has been seen to fail on these)", () => {
    expect(forbiddenUse('import { applyBulk } from "@/server/menu/bulk/service";')).not.toBeNull();
    expect(forbiddenUse('const { undoBulkBatch } = await import("../menu/bulk/undo");')).not.toBeNull();
    expect(forbiddenUse('import { applyBulkAction } from "@/app/admin/(app)/m/[merchant]/menu/bulk/actions";')).not.toBeNull();
    expect(forbiddenUse('import { createAiSuggestion } from "@/server/menu/bulk/suggestions";')).toBeNull();
  });

  it("finds nothing of the kind under src/server/ai", async () => {
    const offenders: string[] = [];
    for (const file of await files(path.join(process.cwd(), "src", "server", "ai"))) {
      const hit = forbiddenUse(await readFile(file, "utf8"));
      if (hit) offenders.push(`${path.relative(process.cwd(), file)}: ${hit}`);
    }
    expect(offenders).toEqual([]);
  });

  it("keeps suggestions.ts, the file AI code may import, from importing anything that writes the menu", async () => {
    const text = await readFile(path.join(process.cwd(), "src", "server", "menu", "bulk", "suggestions.ts"), "utf8");
    const imports = [...text.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    expect(imports.filter((from) => /^\.\/(service|undo|suggestion-review)$/.test(from))).toEqual([]);
  });
});
