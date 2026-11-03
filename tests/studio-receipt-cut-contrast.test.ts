import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * QA round 2, X-1 (#507, R-X-1-11 / T-X-1-13): axe reported `color-contrast` (serious) on the receipt
 * preview's "potong" line — #888888 on the paper's #fffefb at 10 px, 3.51:1 where normal text needs
 * 4.5:1. The text is `aria-hidden`, but the owner still reads it. This locks the colour the preview
 * ships with, so a later restyle cannot put the grey back.
 */

const css = readFileSync("src/app/admin/studio.css", "utf8");
const body = (selector: string) => css.match(new RegExp("\\n" + selector.replaceAll(".", "\\.") + " \\{([^}]*)\\}"))?.[1] ?? "";
const prop = (selector: string, name: string) => body(selector).match(new RegExp(`(?:^|\\n)\\s*${name}:\\s*([^;]+);`))?.[1].trim() ?? "";

type Rgb = [number, number, number];
const hex = (value: string): Rgb => {
  const v = value.trim();
  const long = v.length === 4 ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}` : v;
  return [0, 2, 4].map((i) => parseInt(long.slice(1 + i, 3 + i), 16)) as Rgb;
};
const luminance = (c: Rgb) =>
  c
    .map((x) => x / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
    .reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("receipt preview's cut line (#507, QA round 2)", () => {
  it("reaches 4.5:1 on the paper, so axe has nothing to flag", () => {
    expect(prop(".receipt-paper", "background")).toBe("#fffefb");
    expect(ratio(hex(prop(".receipt-paper-cut", "color")), hex(prop(".receipt-paper", "background")))).toBeGreaterThanOrEqual(4.5);
  });
});
