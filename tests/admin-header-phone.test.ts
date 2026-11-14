import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * #1466: at 390 px the header's user block ("Konsol platform", name, Keluar) ran 46 px past the screen and the
 * whole console scrolled sideways. Real widths are checked in a browser (the PR); this keeps the phone rules from
 * being removed: the bar may wrap before it widens the page, and the pill's long name stays for a screen reader.
 */
const css = readFileSync("src/app/admin/studio.css", "utf8");
const phone = /@media \(max-width: 520px\) \{\s*\.admin-header \{([^}]*)\}([\s\S]*?)\n\}\n/.exec(css);

describe("admin header on a phone", () => {
  it("wraps instead of overflowing", () => {
    expect(phone, "the 520 px header block").not.toBeNull();
    expect(phone![1]).toMatch(/flex-wrap: wrap/);
  });

  it("keeps the full pill name for assistive tech while showing the short one", () => {
    expect(readFileSync("src/app/admin/(app)/layout.tsx", "utf8")).toContain('<span className="admin-header-platform-prefix">Konsol </span>platform');
    expect(phone![2]).toMatch(/\.admin-header-platform-prefix \{[^}]*position: absolute/);
  });
});
