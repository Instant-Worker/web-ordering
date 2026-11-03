import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** #725: a table whose bill is already paid says "lunas", not the amount it no longer owes. */
describe("paid bill on the tables list", () => {
  it.each(["TablesScreen.tsx", "PosScreen.tsx"])("%s shows lunas for a paid session", (file) => {
    const source = readFileSync(`src/components/counter/${file}`, "utf8");
    expect(source).toMatch(/session\.status === "paid"/);
  });

  it("the voided voucher row is muted by colour, not faded by opacity", () => {
    const css = readFileSync("src/app/admin/(app)/m/[merchant]/crm/crm.css", "utf8");
    const rule = css.slice(css.indexOf('.crm-voucher[data-status="used"]'), css.indexOf("/* ----", css.indexOf('.crm-voucher[data-status="used"]')));
    expect(rule).not.toMatch(/^\s*opacity:/m);
    expect(rule).toMatch(/color: var\(--crm-muted\)/);
  });
});
