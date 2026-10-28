import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * #646: after "Tambah hadiah" the confirmation stopped under Studio's sticky header and the sticky CRM
 * tabs on a phone (QA T1 on #633, again on #643). A result message the browser scrolls into view must
 * keep a scroll margin at least as tall as the two bars. Real layout is checked in a browser (the
 * Playwright run in the PR); this keeps the rule from being removed.
 */
const css = readFileSync("src/app/admin/(app)/m/[merchant]/crm/crm.css", "utf8");

describe("scroll margin under the sticky bars", () => {
  const TABS_TOP = Number(/\.crm-tabs \{[^}]*?top: (\d+)px/.exec(css)![1]);
  const BARS = TABS_TOP + 48 + 16 + 8;

  it("covers every CRM result message and card with a margin at least as tall as the header and tabs", () => {
    const rule = /\.crm \.crm-card,\s*\.crm \[role="status"\],\s*\.crm \[role="alert"\] \{\s*scroll-margin-top: (\d+)px;/.exec(css);
    expect(rule, "the shared scroll-margin rule").not.toBeNull();
    expect(Number(rule![1])).toBeGreaterThanOrEqual(BARS);
  });
});
