import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ServingArt, ServingLoader, ServingSpinner, type ServingScene } from "@/components/motion/ServingLoader";

const css = readFileSync(join(__dirname, "../src/app/serving-loader.css"), "utf8");
const motionCss = readFileSync(join(__dirname, "../src/app/motion.css"), "utf8");
const scenes: ServingScene[] = ["cloche", "wok", "bowl"];

describe("serving loaders", () => {
  it.each(scenes)("announces the %s scene by its label and hides the drawing", (scene) => {
    const html = renderToStaticMarkup(createElement(ServingLoader, { scene, label: "Menyiapkan menu…" }));
    expect(html).toContain('role="status"');
    expect(html).toContain(`sl--${scene}`);
    expect(html).toContain(">Menyiapkan menu…</span>");
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("keeps a hidden label for screen readers", () => {
    const html = renderToStaticMarkup(createElement(ServingLoader, { label: "Memuat", hideLabel: true }));
    expect(html).toContain('class="sl__label sl__label--hidden">Memuat</span>');
  });

  it("keeps the spinner silent inside a labelled button, and speaks when it stands alone", () => {
    expect(renderToStaticMarkup(createElement(ServingSpinner))).toMatch(/^<span class="sl-spin" aria-hidden="true">/);
    const alone = renderToStaticMarkup(createElement(ServingSpinner, { label: "Memuat" }));
    expect(alone).toContain('role="status"');
    expect(alone).toContain('aria-label="Memuat"');
  });

  it("draws the bare scene silently", () => {
    expect(renderToStaticMarkup(createElement(ServingArt, { scene: "bowl" }))).toMatch(/^<svg[^>]*aria-hidden="true"/);
  });

  it("defines every keyframe the scenes use", () => {
    const used = [...css.matchAll(/animation:\s*([\w-]+)/g)].map((match) => match[1]);
    const defined = new Set([...(css + motionCss).matchAll(/@keyframes\s+([\w-]+)/g)].map((match) => match[1]));
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => !defined.has(name))).toEqual([]);
  });

  it("never holds a loop's frame, so reduced motion shows the resting pose", () => {
    // motion.css cuts every animation to one instant pass; a loop that fills forwards or both would
    // freeze on its last keyframe instead of the pose drawn in the resting styles.
    const loops = [...css.matchAll(/animation:\s*([^;]+);/g)].map((match) => match[1]).filter((value) => value.includes("infinite"));
    expect(loops.length).toBeGreaterThan(0);
    expect(loops.filter((value) => /\b(both|forwards|backwards)\b/.test(value))).toEqual([]);
  });

  it("takes its colours from the brand contracts, not fixed values", () => {
    expect(css).toMatch(/--sl-primary:\s*var\(--brand-primary, var\(--c-brand,/);
    expect(css).toMatch(/--sl-accent:\s*var\(--brand-accent, var\(--c-accent,/);
  });
});
