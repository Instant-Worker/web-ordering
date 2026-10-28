import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * #646: after "Tambah hadiah" the confirmation stopped under Studio's sticky header and the sticky CRM
 * tabs on a phone (QA T1 on #633, again on #643). A result message the browser scrolls into view must
 * keep a scroll margin at least as tall as the two bars. The bars' height is read from the stylesheet,
 * so changing them without the margin fails here. Real layout is checked in a browser (the Playwright run
 * in the PR); this keeps the rule from being removed or outgrown.
 */
const css = readFileSync("src/app/admin/(app)/m/[merchant]/crm/crm.css", "utf8");
const block = (selector: string) => new RegExp(`${selector.replace(/[.[\]]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)![1]!;
const px = (body: string, property: string) => Number(new RegExp(`(?:^|\\s)${property}: (\\d+)px`).exec(body)![1]);

describe("scroll margin under the sticky bars", () => {
  it("covers every CRM result message and card with a margin at least as tall as the header and tabs", () => {
    const tabs = block(".crm-tabs");
    const link = block(".crm-tabs a");
    // Header (where the tabs stick), the tab links, and the tabs' own top and bottom padding.
    const padding = /padding: (\d+)px/.exec(tabs)![1]!;
    const bars = px(tabs, "top") + px(link, "min-height") + 2 * Number(padding);
    const rule = /\.crm \.crm-card,\s*\.crm \[role="status"\],\s*\.crm \[role="alert"\] \{\s*scroll-margin-top: (\d+)px;/.exec(css);
    expect(rule, "the shared scroll-margin rule").not.toBeNull();
    expect(Number(rule![1])).toBeGreaterThanOrEqual(bars);
  });

  it("keeps clear of the fixed Studio tab bar below, by the height the bar sets (#651)", () => {
    expect(css).toMatch(/\.crm \[role="alert"\] \{[^}]*scroll-margin-bottom: calc\(var\(--studio-tabbar-h, 0px\) \+ 16px\);/);
    const studio = readFileSync("src/app/admin/studio.css", "utf8");
    // The bar sets the variable on the shell the CRM pages live in; its height is its own business.
    expect(studio).toMatch(/\.studio-shell\[data-tabbar\] \{[^}]*--studio-tabbar-h:/);
  });
});
