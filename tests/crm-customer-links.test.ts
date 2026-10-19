import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clearSearchHref, customerListHref, filterHref } from "@/app/admin/(app)/m/[merchant]/crm/_lib/customer-links";

const base = "/admin/m/nostro/crm/customers";

describe("Daftar pelanggan links (QA smoke of #511, S2)", () => {
  it("drops the search on 'Hapus pencarian' and keeps the chip", () => {
    expect(clearSearchHref(base, "lapsed")).toBe(`${base}?filter=lapsed`);
    expect(clearSearchHref(base, "all")).toBe(base);
  });

  it("keeps the search on a filter chip and on paging (the reverse case)", () => {
    expect(filterHref(base, "rina", "birthday")).toBe(`${base}?q=rina&filter=birthday`);
    expect(filterHref(base, "rina", "all")).toBe(`${base}?q=rina`);
    expect(customerListHref(base, { q: "rina", sort: "spend", filter: "new", page: 2 })).toBe(`${base}?q=rina&sort=spend&filter=new&page=2`);
    expect(customerListHref(base, { sort: "recent", filter: "all", page: 1 })).toBe(base);
  });

  it("is what the page's 'Hapus pencarian' link uses", () => {
    const page = readFileSync("src/app/admin/(app)/m/[merchant]/crm/customers/page.tsx", "utf8");
    expect(page).toMatch(/<Link href=\{clearSearchHref\(base, filter\)\}>Hapus pencarian<\/Link>/);
  });
});
