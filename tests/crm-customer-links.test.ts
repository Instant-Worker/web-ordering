import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clearSearchHref, customerExportHref, customerListHref, filterHref } from "@/app/admin/(app)/m/[merchant]/crm/_lib/customer-links";
import { LAPSED_NOTE, LAPSED_RULES } from "@/server/crm/lapsed";
import { CUSTOMER_FILTERS } from "@/server/crm/customers";
import { parseMemberFilters } from "@/server/crm/member-report";
import { PROMO_GROUPS } from "@/server/crm/promo-groups";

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

describe("'Unduh daftar' follows the screen (review of #511, major 2)", () => {
  const exportBase = "/admin/m/nostro/crm/reports/export";
  const read = (href: string) => parseMemberFilters(new URL(href, "https://studio.test").searchParams);

  it("carries the chip, the search, the level and the sort to the file", () => {
    const href = customerExportHref(base, { q: "rina", tier: "8f1c9a52-6a3e-4c1b-9d55-0e7a3b2f1c40", filter: "lapsed", sort: "spend" });
    expect(href.startsWith(`${exportBase}?report=members&`)).toBe(true);
    expect(read(href)).toMatchObject({ search: "rina", tierId: "8f1c9a52-6a3e-4c1b-9d55-0e7a3b2f1c40", filter: "lapsed", sort: "spend", dir: "desc" });
    expect(read(customerExportHref(base, { sort: "points" }))).toMatchObject({ sort: "points", dir: "desc" });
    expect(read(customerExportHref(base, { sort: "new" }))).toMatchObject({ sort: "joined", dir: "desc" });
  });

  it("is the whole list for 'Semua' and the default sort, and ignores a filter it does not know (the reverse case)", () => {
    expect(customerExportHref(base, { filter: "all", sort: "recent" })).toBe(`${exportBase}?report=members`);
    expect(read(customerExportHref(base, {})).filter).toBeUndefined();
    expect(parseMemberFilters(new URLSearchParams("filter=semua")).filter).toBeUndefined();
    expect(parseMemberFilters(new URLSearchParams("filter=all")).filter).toBeUndefined();
  });

  it("is what the page links to", () => {
    const page = readFileSync("src/app/admin/(app)/m/[merchant]/crm/customers/page.tsx", "utf8");
    // The screen's search, level, chip and sort, and its contact view: the owner's list is full, so is the file (#551, review of #559).
    expect(page).toContain("href={customerExportHref(base, { q: query.q, tier: tierId, filter, sort, fullContact })}");
    expect(page).not.toContain("reports/export?report=members`");
  });
});

describe("'Lama tidak datang' is one rule (PM CRM on #511)", () => {
  it("is the promo group's rule: ordered before, not in 30 days, last within 180 days", () => {
    expect(LAPSED_RULES).toEqual({ minOrders: 1, inactiveForDays: 30, orderedWithinDays: 180 });
    expect(PROMO_GROUPS.find((g) => g.key === "lapsed")!.rules(new Date())).toEqual(LAPSED_RULES);
  });

  it("is used by the list chip and the file, not written out again", () => {
    const customers = readFileSync("src/server/crm/customers.ts", "utf8");
    expect(customers).toContain("segmentCondition(LAPSED_RULES, merchantId, now)");
    expect(customers).not.toMatch(/LAPSED_DAYS \* 86_400_000/);
    const report = readFileSync("src/server/crm/member-report.ts", "utf8");
    expect(report).toContain("customerFilterCondition(filters.filter, merchantId, filters.now ?? new Date())");
  });
});

describe("the 'Lama tidak datang' chip says who it leaves out (review 5588323952)", () => {
  it("carries the promo group's own note, 180-day bound included", () => {
    expect(LAPSED_NOTE).toMatch(/30 hari/);
    expect(LAPSED_NOTE).toMatch(/6 bulan/);
    expect(CUSTOMER_FILTERS.find((f) => f.key === "lapsed")?.note).toBe(LAPSED_NOTE);
    expect(PROMO_GROUPS.find((g) => g.key === "lapsed")?.note).toBe(LAPSED_NOTE);
  });

  it("has no note for 'Semua' (the reverse case)", () => {
    expect(CUSTOMER_FILTERS.find((f) => f.key === "all")?.note).toBeUndefined();
  });
});
