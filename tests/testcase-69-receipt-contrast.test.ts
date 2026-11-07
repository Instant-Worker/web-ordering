import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * Kontras teks "potong" di pratinjau struk (R-X-1-11, T-X-1-13, #507).
 * axe di Studio › Struk: `color-contrast` (serious) pada
 * `<div class="receipt-paper-cut" aria-hidden="true">potong</div>`.
 * Rasio 3,51:1 (#888888 di atas #fffefb, 10 px), sedangkan yang diwajibkan 4,5:1.
 * Lokasi: `src/components/printing/ReceiptPaper.tsx:69`.
 */

const css = readFileSync("src/app/admin/studio.css", "utf8");

function rule(selector: string): string {
  const match = css.match(new RegExp(`\\n${selector.replace(/\./g, "\\.")}\\s*\\{([^}]*)\\}`, "i"));
  return match ? match[1] : "";
}

function variable(name: string): string {
  const match = css.match(new RegExp(`${name}:\\s*(#[0-9a-f]{3,6})`, "i"));
  return match ? match[1] : "";
}

function prop(body: string, name: string): string {
  const match = body.match(new RegExp(`(?:^|\\n)\\s*${name}:\\s*([^;]+);`, "i"));
  return match ? match[1].trim() : "";
}

type Rgba = [number, number, number, number];

function parse(value: string): Rgba {
  const v = value.startsWith("var(") ? variable(value.slice(4, -1)) : value;
  if (v === "#fff") return [255, 255, 255, 1];
  if (v.startsWith("#")) {
    const hex = v.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
        1,
      ];
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      1,
    ];
  }
  const m = v.match(/rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]\s*([\d.]+))?\)/)!;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function luminance(c: number[]): number {
  return c
    .slice(0, 3)
    .map((x) => x / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
    .reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  // Blend foreground over background
  const blended = fg.slice(0, 3).map((x, i) => x * fg[3] + bg[i] * (1 - fg[3]));
  const [a, b] = [luminance(blended), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

describe("receipt 'potong' text contrast (#507)", () => {
  it("has at least 4.5:1 contrast ratio on the receipt paper background", () => {
    const cutRule = rule(".receipt-paper-cut");
    expect(cutRule).toBeTruthy();

    const color = prop(cutRule, "color");
    expect(color).toBeTruthy();

    // Background is the receipt paper color (--studio-surface or similar)
    // The paper uses a cream color #fffefb per #507
    const fg = parse(color);
    const bg = parse("#fffefb"); // paper background from issue

    const ratio = contrastRatio(fg, bg);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  // Boundary: verify the old #888 color fails (3.51:1)
  it("detects the old #888 color as insufficient contrast", () => {
    const fg = parse("#888888");
    const bg = parse("#fffefb");
    const ratio = contrastRatio(fg, bg);
    expect(ratio).toBeLessThan(4.5);
    expect(ratio).toBeCloseTo(3.51, 1);
  });
});
