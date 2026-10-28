import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * Guard for QA #657: "Total tagihan" on the pay sheet's dark box read 2.34:1 (axe), grey ink on near
 * black. The label's colour, blended over the box, must reach WCAG AA for normal text (4.5:1).
 */

const css = readFileSync("src/app/counter/counter.css", "utf8");
const rule = (selector: string) => css.match(new RegExp(`\\n${selector.replace(/\./g, "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";
const prop = (body: string, name: string) => body.match(new RegExp(`(?:^|\\n)\\s*${name}:\\s*([^;]+);`))?.[1].trim() ?? "";
const variable = (name: string) => css.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i"))![1];

type Rgba = [number, number, number, number];
function parse(value: string): Rgba {
  const v = value.startsWith("var(") ? variable(value.slice(4, -1)) : value;
  if (v === "#fff") return [255, 255, 255, 1];
  if (v.startsWith("#")) return [0, 2, 4].map((i) => parseInt(v.slice(1 + i, 3 + i), 16)).concat(1) as Rgba;
  const m = v.match(/rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)(?:\s*[/,]\s*([\d.]+))?\)/)!;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}
const luminance = (c: number[]) =>
  c
    .slice(0, 3)
    .map((x) => x / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
    .reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);

describe("pay sheet's amount due box (QA #657)", () => {
  it("the 'Total tagihan' label reaches 4.5:1 on the dark box", () => {
    const bg = parse(prop(rule(".c-due"), "background"));
    const fg = parse(prop(rule(".c-due span"), "color"));
    const blended = fg.slice(0, 3).map((x, i) => x * fg[3] + bg[i] * (1 - fg[3]));
    const [a, b] = [luminance(blended), luminance(bg)].sort((x, y) => y - x);
    expect((a + 0.05) / (b + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
