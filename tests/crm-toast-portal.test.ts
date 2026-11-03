import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ui = "src/app/admin/(app)/m/[merchant]/crm/_ui/";

/** #724: the CRM undo toast must not sit inside the page, where a containing block pushes it off a wide screen. */
describe("CRM undo toast", () => {
  it.each(["GiveVoucher.tsx", "StarterPack.tsx", "SendToast.tsx"])("%s draws its toast through CrmToast", (file) => {
    const source = readFileSync(ui + file, "utf8");
    expect(source).toMatch(/<CrmToast[ >]/);
    expect(source).not.toMatch(/<div className="crm-(starter|ready)-toast"/);
  });

  it("CrmToast renders under document.body", () => {
    const source = readFileSync(ui + "CrmToast.tsx", "utf8");
    expect(source).toMatch(/createPortal\([\s\S]*document\.body/);
  });

  it.each([
    [".crm-starter-toast {", ".crm-starter-toast button {"],
    [".crm-ready-toast {", ".crm-ready-toast small {"],
  ])("%s does not depend on variables scoped to the CRM page", (from, to) => {
    const css = readFileSync("src/app/admin/(app)/m/[merchant]/crm/crm.css", "utf8");
    expect(css.slice(css.indexOf(from), css.indexOf(to))).not.toMatch(/var\(--crm-/);
  });

  it("the tab bar height reaches the toast under <body>", () => {
    const css = readFileSync("src/app/admin/studio.css", "utf8");
    expect(css).toMatch(/:root:has\(\.studio-shell\[data-tabbar\]\)\s*\{\s*--studio-tabbar-h/);
  });
});
