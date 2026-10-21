import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * #547 (QA smoke of #536): with a pending refund, Studio › Pembayaran widened to 533 px on a 390 px
 * phone. Its seven-column table now stacks each refund into labelled rows on a phone, inside its card.
 */
const page = readFileSync(join(process.cwd(), "src/app/admin/(app)/m/[merchant]/payments/page.tsx"), "utf8");
const css = readFileSync(join(process.cwd(), "src/app/admin/studio.css"), "utf8");

describe("Refund menunggu on a phone (#547)", () => {
  const table = page.slice(page.indexOf("studio-refund-table"), page.indexOf("</table>"));

  it("labels every cell, so a stacked row still says what each value is", () => {
    expect(table.length).toBeGreaterThan(0);
    const cells = table.match(/<td\b[^>]*>/g) ?? [];
    expect(cells.length).toBe(7);
    for (const cell of cells) expect(cell).toMatch(/data-label="[^"]+"/);
  });

  it("stacks the table on a phone instead of letting it widen the page", () => {
    const phone = css.slice(css.indexOf("/* Refund menunggu on a phone (#547) */"));
    expect(phone).toMatch(/@media \(max-width: 560px\)\s*\{[\s\S]*\.studio-refund-table tr\s*\{[^}]*display: block/);
    expect(phone).toMatch(/\.studio-refund-table thead\s*\{[^}]*(position: absolute|display: none)/);
  });
});
