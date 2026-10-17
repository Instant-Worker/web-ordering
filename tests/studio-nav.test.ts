import { describe, expect, it } from "vitest";
import { currentNavHref, studioNavGroups } from "@/lib/studio/nav";

const BASE = "/admin/m/kedai";
const every = () => true;
const only = (...codes: string[]) => (code: string) => codes.includes(code);

describe("Studio navigation groups (#188)", () => {
  it("puts an owner's sections in the five approved groups, in order, without Mulai", () => {
    const groups = studioNavGroups(BASE, every);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      ["Hari ini", ["Ringkasan", "Pesanan", "Reservasi", "Tutup sementara"]],
      ["Menu", ["Menu", "Stok", "Banner", "Promo"]],
      ["Cabang", ["Cabang", "Meja & QR", "Form pesanan"]],
      ["Uang", ["Laporan", "Shift kasir", "Pembayaran", "Pajak & biaya"]],
      ["Lainnya", ["Pelanggan", "Brand", "Struk", "Staf & izin", "Pengaturan"]],
    ]);
    const hrefs = groups.flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs).not.toContain(`${BASE}/setup`);
    expect(hrefs).toContain(`${BASE}/reservations`);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("lists only what the permissions open and drops a group left empty", () => {
    const cashier = studioNavGroups(BASE, only("menu.read"));
    expect(cashier.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      ["Menu", ["Menu", "Banner"]],
      ["Cabang", ["Meja & QR"]],
    ]);
    const reports = studioNavGroups(BASE, only("report.read"));
    expect(reports.find((g) => g.id === "today")?.items.map((i) => i.label)).toEqual(["Ringkasan", "Pesanan"]);
    expect(reports.find((g) => g.id === "money")?.items.map((i) => i.label)).toEqual(["Laporan", "Shift kasir"]);
  });

  it("marks the longest matching address as current, so Ringkasan is not current on every page", () => {
    const items = studioNavGroups(BASE, every).flatMap((g) => g.items);
    expect(currentNavHref(items, BASE)).toBe(BASE);
    expect(currentNavHref(items, `${BASE}/orders/123`)).toBe(`${BASE}/orders`);
    expect(currentNavHref(items, `${BASE}/setup`)).toBe(BASE);
    expect(currentNavHref(items, "/admin/m/lain/menu")).toBeUndefined();
  });
});
