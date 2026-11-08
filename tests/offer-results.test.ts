import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OFFER_SPARSE_BELOW, parseOfferPeriod, summarizeOfferResults, type OfferSourceRow } from "@/lib/crm/offer-results";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: unknown }) => createElement("a", { href, ...rest }, children as never) }));
vi.mock("@/app/admin/(app)/m/[merchant]/crm/_ui/CountUp", () => ({ CountUp: ({ value }: { value: number }) => createElement("span", null, `Rp${value}`) }));
const { OfferResults } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/OfferResults");

const row = (source: OfferSourceRow["source"], shown: number, accepted: number, purchased: number, revenue: number): OfferSourceRow => ({ source, shown, accepted, purchased, revenue });
const rows = [row("rule", 40, 12, 8, 160_000), row("habit", 0, 0, 0, 0), row("pairing", 60, 9, 4, 72_000), row("popular", 10, 1, 0, 0)];
const html = (props: Partial<Parameters<typeof OfferResults>[0]>) =>
  renderToStaticMarkup(createElement(OfferResults, { slug: "nostro", period: 30, rows, failed: false, unfeaturedHref: "/admin/m/nostro/menu/highlights", ...props }));

describe("Hasil rekomendasi dan tawaran (ORD2-18c)", () => {
  it("adds the sources up and divides only when there is something to divide", () => {
    expect(summarizeOfferResults(rows)).toEqual({ shown: 110, accepted: 22, purchased: 12, revenue: 232_000, acceptRate: 0.2, revenuePerSale: 19_333, sparse: false });
    expect(summarizeOfferResults([])).toMatchObject({ shown: 0, acceptRate: null, revenuePerSale: null, sparse: true });
    expect(summarizeOfferResults([row("rule", OFFER_SPARSE_BELOW - 1, 3, 0, 0)]).sparse).toBe(true);
  });

  it("takes 7, 30 or 90 days and falls back to 30 for anything else", () => {
    expect(["7", "30", "90", "365", "abc", undefined].map(parseOfferPeriod)).toEqual([7, 30, 90, 30, 30, 30]);
  });

  it("shows the totals, the table per source and the period choice with the current one marked", () => {
    const out = html({});
    expect(out).toContain("Tampil");
    expect(out).toContain("Tambahan omzet");
    expect(out).toContain("Aturan Anda");
    expect(out).toContain('aria-current="page"');
    expect(out).toContain("/admin/m/nostro/saran-tambahan?hari=7");
    expect(out).toContain("20% diambil tamu");
  });

  it("shows counts without percentages while the data is thin", () => {
    const out = html({ rows: [row("rule", 5, 2, 1, 18_000)] });
    expect(out).toContain("Datanya masih sedikit");
    expect(out).not.toContain("diambil tamu");
  });

  it("invites the owner to the menu recommendations when nothing was shown", () => {
    const out = html({ rows: [row("rule", 0, 0, 0, 0)] });
    expect(out).toContain("Belum ada tawaran yang tampil");
    expect(out).toContain('href="/admin/m/nostro/menu/highlights"');
  });

  it("says the results could not be read and offers a retry, without hiding the page", () => {
    const out = html({ rows: null, failed: true });
    expect(out).toContain('role="alert"');
    expect(out).toContain("Coba lagi");
    expect(out).toContain("tidak terganggu");
  });
});
