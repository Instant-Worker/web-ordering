import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* The kitchen screen is read from a metre away: every text colour of the board keeps 4.5:1 on the surface it sits on (FASE3-01, WCAG AA). */

const css = readFileSync("src/components/kds/kds.css", "utf8");
const token = (name: string) => new RegExp(`--kds-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css)?.[1] ?? "";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("KDS contrast", () => {
  const pairs: [string, string, string][] = [
    ["ink", "bg", "text on the board"],
    ["ink", "surface", "text on a ticket"],
    ["muted", "surface", "secondary text on a ticket"],
    ["muted", "bg", "secondary text on the board"],
    ["warn", "surface", "HAMPIR timer"],
    ["warn", "bg", "HAMPIR count"],
    ["late", "late-bg", "TERLAMBAT timer on a late ticket"],
    ["late", "bg", "TERLAMBAT count"],
    ["ink", "late-bg", "items on a late ticket"],
    ["muted", "late-bg", "secondary text on a late ticket"],
    ["warn", "late-bg", "notes on a late ticket"],
  ];
  it.each(pairs)("%s on %s reaches 4.5:1 (%s)", (fg, bg) => {
    expect(ratio(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });
  it("keeps white button text readable on the action colours", () => {
    expect(ratio("#ffffff", token("action"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#ffffff", token("action-armed"))).toBeGreaterThanOrEqual(4.5);
  });
  it("sizes the action button for a touch (56 px) and the tools for 44 px or more", () => {
    expect(/\.kds-action\s*\{[^}]*min-height:\s*56px/.test(css)).toBe(true);
    expect(/\.kds-tool\s*\{[^}]*min-height:\s*48px/.test(css)).toBe(true);
  });
  it("writes no animation or timing of its own, only the shared motion token", () => {
    expect(css).not.toMatch(/animation|@keyframes|\d+ms|\d+s\b/);
    expect(css).toContain("prefers-reduced-motion: no-preference");
  });
});
