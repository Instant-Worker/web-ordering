import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { motionDuration, motionEasing } from "@/lib/motion";

const root = join(__dirname, "..");
const motionCss = readFileSync(join(root, "src/app/motion.css"), "utf8");

function filesUnder(dir: string, extensions: string[]): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path, extensions);
    return extensions.some((extension) => entry.name.endsWith(extension)) ? [path] : [];
  });
}

function cssToken(name: string) {
  const match = motionCss.match(new RegExp(`--${name}:\\s*([^;]+);`));
  return match?.[1].trim();
}

/** Motion declarations that bring their own timing instead of using a --motion-* or --ease-* token. */
function untokenizedMotion(css: string) {
  const problems: string[] = [];
  const declaration = /(?:^|[;{\s])((?:transition|animation)(?:-duration|-delay|-timing-function)?)\s*:\s*([^;}]+)/g;
  for (const [, property, value] of css.matchAll(declaration)) {
    let bare = value;
    // Strip var(...) until none are left, so values inside tokens and calc() are not counted.
    while (/var\([^()]*\)/.test(bare)) bare = bare.replace(/var\([^()]*\)/g, "");
    if (/\d*\.?\d+m?s\b/.test(bare) || /cubic-bezier|steps\(|\bease(?:-in|-out|-in-out)?\b/.test(bare)) {
      problems.push(`${property}: ${value.trim()}`);
    }
  }
  return problems;
}

describe("motion tokens", () => {
  it("keeps the CSS and TypeScript durations the same", () => {
    for (const [name, ms] of Object.entries(motionDuration)) {
      expect(cssToken(`motion-${name}`), name).toBe(`${ms}ms`);
    }
  });

  it("keeps the CSS and TypeScript easings the same", () => {
    for (const [name, curve] of Object.entries(motionEasing)) {
      expect(cssToken(`ease-${name}`), name).toBe(curve);
    }
  });

  it("finds a raw duration or curve in a motion declaration", () => {
    expect(untokenizedMotion(".a { transition: opacity 200ms ease; }")).toHaveLength(1);
    expect(untokenizedMotion(".a { animation: spin 1.2s linear infinite; }")).toHaveLength(1);
    expect(untokenizedMotion(".a { animation-delay: calc(var(--i, 0) * 35ms); }")).toHaveLength(1);
    expect(untokenizedMotion(".a { transition: transform var(--motion-fast) cubic-bezier(.2,0,0,1); }")).toHaveLength(1);
  });

  it("accepts motion built from tokens", () => {
    const css = `.a { transition: opacity var(--motion-fast) var(--ease-standard), transform var(--motion-base) var(--ease-pop); }
      .b { animation: rise-in var(--motion-slow) var(--ease-enter) both; animation-delay: calc(var(--i, 0) * var(--motion-stagger)); }
      .c { animation: rise-in linear both; animation-timeline: view(); }`;
    expect(untokenizedMotion(css)).toEqual([]);
  });

  it("is the only source of timings in every stylesheet", () => {
    const sheets = filesUnder(join(root, "src"), [".css"]).filter((path) => !path.endsWith("motion.css"));
    const problems = sheets.flatMap((path) =>
      untokenizedMotion(readFileSync(path, "utf8")).map((problem) => `${relative(root, path)} → ${problem}`),
    );
    expect(problems).toEqual([]);
  });

  it("keeps easing curves out of components", () => {
    const sources = filesUnder(join(root, "src"), [".ts", ".tsx"]).filter((path) => !path.endsWith("lib/motion.ts"));
    const offenders = sources.filter((path) => readFileSync(path, "utf8").includes("cubic-bezier("));
    expect(offenders.map((path) => relative(root, path))).toEqual([]);
  });
});
