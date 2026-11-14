import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { cartFly, distanceV2, easeInOutCubic, flightPoint, gallerySpring, motionDuration, motionEasing, motionV2, springEasing } from "@/lib/motion";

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

/** Custom properties outside motion.css that hold their own timing or curve instead of pointing at a token. */
function localMotionProperties(css: string) {
  const problems: string[] = [];
  for (const [, name, value] of css.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) {
    let bare = value;
    while (/var\([^()]*\)/.test(bare)) bare = bare.replace(/var\([^()]*\)/g, "");
    if (/(?:^|[\s(,])\d*\.?\d+m?s\b/.test(bare) || /cubic-bezier|steps\(|\bease(?:-in|-out|-in-out)?\b/.test(bare)) {
      problems.push(`${name}: ${value.trim()}`);
    }
  }
  return problems;
}

/** UI code: .tsx files, src/components and src/lib (where motion hooks and helpers live), or any file that animates. */
function isMotionCode(path: string, source: string) {
  return /\.tsx$|\/src\/(?:components|lib)\//.test(path) || /\bmotion|\.animate\(/.test(source);
}

/** Scripted motion that brings its own curve or a duration string instead of importing @/lib/motion. */
function untokenizedScript(source: string, ui = true) {
  const problems: string[] = [];
  if (/cubic-bezier\(|steps\(/.test(source)) problems.push("curve");
  if (/\bease(?:-in|-out|-in-out)?\b/.test(source.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, ""))) problems.push("ease keyword");
  if (/["'`][^"'`\n]*\b\d*\.?\d+m?s\b[^"'`\n]*["'`]/.test(source)) problems.push("duration string");
  // A bare number handed to a duration or delay (framer-style `duration: 0.3`, `delay: 200`). Only UI
  // code animates, so a retry or queue `delay` in server code is not motion.
  if (ui && /\b(?:duration|delay)\s*:\s*\d*\.?\d+\b/.test(source.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, ""))) problems.push("bare duration");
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

  it("keeps the v2 CSS and TypeScript values the same", () => {
    const css: Record<string, string> = {
      instant: "instant", quick: "quick", base: "base", cardDetail: "card-detail", shared: "shared", amount: "amount",
      reducedFade: "reduced-fade", shakeDuration: "shake",
    };
    for (const [name, suffix] of Object.entries(css)) {
      expect(cssToken(`motion-v2-${suffix}`), name).toBe(`${motionV2[name as keyof typeof motionV2]}ms`);
    }
    expect(Object.keys(css).concat("shakeCount")).toEqual(Object.keys(motionV2));
    expect(cssToken("distance-v2-step")).toBe(`${distanceV2.step}px`);
    expect(cssToken("distance-v2-shake")).toBe(`${distanceV2.shake}px`);
  });

  it("keeps the classic tokens as they were, plus pulse (queue screen)", () => {
    expect(motionDuration).toEqual({ press: 120, fast: 160, base: 240, emphasis: 320, slow: 480, travel: 640, ambient: 1600, pulse: 1200, stagger: 40 });
    expect(Object.values(motionEasing)).toHaveLength(5);
  });

  it("keeps the add-to-cart motion at the owner's values (13 Nov 2026) and the order of the steps", () => {
    expect(cartFly).toMatchObject({ lift: 280, fly: 1100, impact: 400, settle: 400, count: 300, bulge: 90, maxInFlight: 3 });
    expect(cartFly.lift + cartFly.fly + cartFly.impact).toBeGreaterThan(1700);
    expect(motionDuration.fast).toBe(160);
  });

  it("flies the photo on an in-out cubic arc from its place to the cart icon", () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.25)).toBeLessThan(0.25);
    expect(easeInOutCubic(0.75)).toBeGreaterThan(0.75);
    const start = flightPoint(0, -300, 500);
    const end = flightPoint(1, -300, 500);
    expect(start).toEqual({ x: 0, y: -cartFly.liftRise });
    expect(end.x).toBeCloseTo(-300);
    expect(end.y).toBeCloseTo(500);
    // At the middle it is a full bulge away from the straight line, and none when the bulge is 0.
    expect(flightPoint(0.5, -300, 500).x).toBeCloseTo(-150 + cartFly.bulge);
    expect(flightPoint(0.5, -300, 500, 0).x).toBeCloseTo(-150);
  });

  it("turns the gallery spring into a linear() curve from 0 to 1", () => {
    const curve = springEasing(gallerySpring);
    const points = curve.replace(/^linear\(|\)$/g, "").split(", ").map(Number);
    expect(points[0]).toBe(0);
    expect(points.at(-1)).toBe(1);
    // Underdamped (zeta about 0.87): it overshoots a little, then settles.
    expect(Math.max(...points)).toBeGreaterThan(1);
    expect(Math.max(...points)).toBeLessThan(1.1);
    expect(Math.abs(points.at(-2)! - 1)).toBeLessThan(0.02);
  });

  it("keeps the spring curve to a sane number of points", () => {
    const count = (steps: number) => springEasing(gallerySpring, steps).split(", ").length;
    expect(count(24)).toBe(25);
    expect(count(0)).toBe(3);
    expect(count(-5)).toBe(3);
    expect(count(1e9)).toBe(121);
    expect(count(7.6)).toBe(9);
    expect(count(Number.NaN)).toBe(25);
    expect(springEasing(gallerySpring, 0)).toMatch(/^linear\(0\.000, [\d.]+, 1\)$/);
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

  it("finds a local timing variable that bypasses the tokens", () => {
    expect(localMotionProperties(".a { --x: 400ms; transition: opacity var(--x); }")).toHaveLength(1);
    expect(localMotionProperties(".a { --e: cubic-bezier(0.2, 0, 0, 1); }")).toHaveLength(1);
    expect(localMotionProperties(".a { --x: var(--motion-fast); --shadow: 0 1px 2px black; --gap: 1.5rem; }")).toEqual([]);
  });

  it("finds scripted motion that bypasses the tokens", () => {
    expect(untokenizedScript('el.animate(frames, { easing: "ease-in", duration: 300 });')).toContain("ease keyword");
    expect(untokenizedScript('<div style={{ animationDuration: "700ms" }} />')).toContain("duration string");
    expect(untokenizedScript('el.animate(frames, { easing: motionEasing.enter, duration: motionDuration.base });')).toEqual([]);
    expect(untokenizedScript("motion.div.animate({ opacity: 1 }, { duration: 0.3 });")).toContain("bare duration");
    expect(untokenizedScript("await queue.add(job, { delay: 500 });", false)).toEqual([]);
    expect(isMotionCode("/repo/src/lib/use-slide.ts", 'const { motionDuration } = await import("./motion");')).toBe(true);
    expect(isMotionCode("/repo/src/app/fade.ts", "el.animate(frames, { duration: 300 });")).toBe(true);
    expect(isMotionCode("/repo/src/server/crm/jobs.ts", "await queue.add(job, { delay: 500 });")).toBe(false);
    expect(isMotionCode("/repo/src/server/crm/vouchers.ts", "const promotion = { delay: 500 };")).toBe(false);
  });

  it("is the only source of timings in every stylesheet", () => {
    const sheets = filesUnder(join(root, "src"), [".css"]).filter((path) => !path.endsWith("motion.css"));
    const problems = sheets.flatMap((path) =>
      [...untokenizedMotion(readFileSync(path, "utf8")), ...localMotionProperties(readFileSync(path, "utf8"))].map(
        (problem) => `${relative(root, path)} → ${problem}`,
      ),
    );
    expect(problems).toEqual([]);
  });

  it("keeps timings and curves out of components", () => {
    const sources = filesUnder(join(root, "src"), [".ts", ".tsx"]).filter((path) => !path.endsWith("lib/motion.ts"));
    const problems = sources.flatMap((path) => {
      const source = readFileSync(path, "utf8");
      return untokenizedScript(source, isMotionCode(path, source)).map((problem) => `${relative(root, path)} → ${problem}`);
    });
    expect(problems).toEqual([]);
  });
});
