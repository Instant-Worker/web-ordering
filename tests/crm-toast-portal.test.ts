import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ui = "src/app/admin/(app)/m/[merchant]/crm/_ui/";

/** #724: the CRM undo toast must not sit inside the page, where a containing block pushes it off a wide screen. */
describe("CRM undo toast", () => {
  it.each(["GiveVoucher.tsx", "StarterPack.tsx"])("%s draws its toast through CrmToast", (file) => {
    const source = readFileSync(ui + file, "utf8");
    expect(source).toContain("<CrmToast>");
    expect(source).not.toContain('className="crm-starter-toast"');
  });

  it("CrmToast renders under document.body", () => {
    const source = readFileSync(ui + "CrmToast.tsx", "utf8");
    expect(source).toMatch(/createPortal\([\s\S]*document\.body/);
  });

  it("the toast styles do not depend on variables scoped to the CRM page", () => {
    const css = readFileSync("src/app/admin/(app)/m/[merchant]/crm/crm.css", "utf8");
    const block = css.slice(css.indexOf(".crm-starter-toast {"), css.indexOf(".crm-starter-toast button {"));
    expect(block).not.toMatch(/var\(--crm-/);
  });
});
