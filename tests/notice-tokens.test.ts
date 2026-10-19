import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * The guest's notice colours live in one place (#493 review): the tokens on :root. A rule that writes
 * one of their hex values itself drifts the next time the palette moves, so this fails on any such
 * value outside :root.
 */

const NOTICE_HEX = ["#7a4a0b", "#6b4109", "#fdf1dc"];

describe("notice colour tokens", () => {
  it("writes the notice colours only as tokens on :root", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    const rootEnd = css.indexOf("}", css.indexOf(":root {"));
    const rest = css.slice(rootEnd + 1).toLowerCase();
    const found = NOTICE_HEX.filter((hex) => rest.includes(hex));
    expect(found).toEqual([]);
  });

  it("defines every notice token on :root", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    const root = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
    for (const token of ["--notice-ink:", "--notice-ink-strong:", "--notice-surface:"]) expect(root).toContain(token);
  });
});
