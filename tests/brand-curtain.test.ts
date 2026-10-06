import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandScope } from "@/components/ordering/BrandPicker";
import { RouteCurtain } from "@/components/ordering/RouteTransition";

const css = readFileSync(join(__dirname, "../src/app/globals.css"), "utf8");

describe("the page transition on one brand's store list (ADR-049)", () => {
  it("draws the chosen brand's mark in the brand's own variables", () => {
    const html = renderToStaticMarkup(
      createElement(BrandScope, { look: { name: "Roti Uji", markUrl: null, style: { "--brand-primary": "#7a3e9d" } } }, createElement("p", null, "isi")),
    );
    expect(html).toMatch(/^<div style="--brand-primary:#7a3e9d"><span class="route-curtain" data-scope="page" aria-hidden="true">/);
    expect(html).toContain('<span class="route-curtain__mark">R</span>');
    expect(html).toContain("<p>isi</p>");
  });

  it("uses the brand's uploaded mark when it has one", () => {
    const html = renderToStaticMarkup(
      createElement(BrandScope, { look: { name: "Roti Uji", markUrl: "https://files.test/mark.webp", style: {} } }, null),
    );
    expect(html).toContain('<img src="https://files.test/mark.webp" alt=""/>');
  });

  it("keeps the layout's curtain as before, and hides it only where a page draws its own", () => {
    expect(renderToStaticMarkup(createElement(RouteCurtain, { name: "Nostro Cafe", markUrl: null }))).toBe(
      '<span class="route-curtain" aria-hidden="true"><span class="route-curtain__rule"></span><span class="route-curtain__mark">N</span></span>',
    );
    expect(css).toContain('.app-shell:has(.route-curtain[data-scope="page"]) > .route-curtain:not([data-scope="page"]) { display: none; }');
  });
});
