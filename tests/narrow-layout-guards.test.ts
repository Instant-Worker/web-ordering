import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const crmDir = "src/app/admin/(app)/m/[merchant]/crm";

// jsdom has no layout, so these guard the rules that keep a 390 px page from scrolling sideways.
describe("390 px layout guards", () => {
  it("keeps the segment link out of the details summary (#628)", () => {
    const summaries = read(`${crmDir}/segments/page.tsx`).match(/<summary>[\s\S]*?<\/summary>/g) ?? [];
    expect(summaries.length).toBeGreaterThan(0);
    for (const summary of summaries) expect(summary).not.toMatch(/<Link|<button|<a /);
  });

  it("scrolls the customer table inside its own box (#642)", () => {
    expect(read(`${crmDir}/customers/page.tsx`)).toMatch(/<div className="crm-table-scroll">\s*<table className="crm-table">/);
  });

  it("keeps a long menu name inside the card (#636)", () => {
    expect(read(`${crmDir}/crm.css`)).toMatch(/\.crm-starter-other select \{[^}]*max-width: 100%;[^}]*text-overflow: ellipsis/);
  });

  it("wraps the quick cash buttons instead of widening the sheet (#613)", () => {
    expect(read("src/app/counter/counter.css")).toMatch(/\.c-quick \{[^}]*auto-fit, minmax\(min\(96px, 100%\), 1fr\)/);
  });
});
