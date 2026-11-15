import { describe, expect, it } from "vitest";
import { currentNavHref, studioNavGroups } from "@/lib/studio/nav";
import { STARTER_ROLES } from "@/server/staff/roles";
import { studioNavFor } from "@/server/studio/nav-access";

const BASE = "/admin/m/kedai";
const every = () => true;
const only = (...codes: string[]) => (code: string) => codes.includes(code);

describe("Studio navigation groups (#188)", () => {
  it("puts an owner's sections in the five approved groups, in order, without Mulai", () => {
    const groups = studioNavGroups(BASE, every, { summary: true });
    expect(groups.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      ["Hari ini", ["Ringkasan", "Ringkasan WA", "Pesanan", "Dapur", "Pelanggan", "Reservasi", "Tutup sementara"]],
      ["Menu", ["Menu", "Stok", "Banner", "Promo", "Saran tambahan"]],
      ["Cabang", ["Cabang", "Meja & QR", "Form pesanan"]],
      ["Uang", ["Laporan", "Laporan PB1", "Rekonsiliasi", "Laba rugi", "Biaya operasional", "Shift kasir", "Pembayaran", "Pajak & biaya"]],
      ["Lainnya", ["Brand", "Struk", "Kak Servi", "Staf & izin", "Pengaturan"]],
    ]);
    const hrefs = groups.flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs).not.toContain(`${BASE}/setup`);
    expect(hrefs).toContain(`${BASE}/reservations`);
    expect(hrefs).toContain(`${BASE}/ringkasan-harian`);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("lists Agen under Hari ini, with a Baru tag, only when the layout says the agent is on and the login may ask it", () => {
    const labels = (agent: boolean) => studioNavGroups(BASE, every, { agent }).find((g) => g.id === "today")!.items.map((i) => i.label);
    expect(labels(false)).not.toContain("Agen");
    expect(labels(true).slice(0, 2)).toEqual(["Ringkasan", "Agen"]);
    expect(studioNavGroups(BASE, every, { agent: true }).flatMap((g) => g.items).find((i) => i.label === "Agen")).toMatchObject({ href: `${BASE}/agent`, tag: "Baru" });
  });

  it("opens Kak Servi for wa_order.manage only (ADR-090, part d1)", () => {
    const labels = (...codes: string[]) => studioNavGroups(BASE, only(...codes)).flatMap((g) => g.items.map((i) => i.label));
    expect(labels("store.read", "staff.manage")).not.toContain("Kak Servi");
    expect(labels("wa_order.manage")).toEqual(["Kak Servi"]);
  });

  it("opens Rekonsiliasi for recon.read only, not for report.read (ADR-089)", () => {
    const labels = (...codes: string[]) => studioNavGroups(BASE, only(...codes)).flatMap((g) => g.items.map((i) => i.label));
    expect(labels("report.read")).not.toContain("Rekonsiliasi");
    expect(labels("recon.read")).toEqual(["Rekonsiliasi"]);
    expect(STARTER_ROLES.some((r) => r.permissions.includes("recon.read") || r.permissions.includes("recon.upload"))).toBe(false);
  });

  it("lists only what the permissions open and drops a group left empty", () => {
    const cashier = studioNavGroups(BASE, only("menu.read"));
    // A Kasir login: no Cabang group, since "Meja & QR" asks for store.read like its page (review of #204).
    expect(cashier.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([["Menu", ["Menu", "Banner"]]]);
    // The starter Kasir role also has menu.availability, which opens Stok for its "Habis" switches. This
    // tests studioNavFor, from the role itself; the source check below pins that the merchant layout
    // builds its nav with it (a layout file may export only Next's own names), so together a layout
    // that went back to can("stock.manage") for Stok fails here (reviews of #264 and #280).
    const kasir = { permissions: new Set(STARTER_ROLES.find((r) => r.name === "Kasir")!.permissions) };
    expect(kasir.permissions.has("stock.manage")).toBe(false);
    const kasirNav = studioNavFor(BASE, kasir, { summary: false });
    expect(kasirNav.find((g) => g.id === "menu")?.items.map((i) => i.label)).toContain("Stok");
    // Without menu.availability or stock.manage, no Stok.
    expect(studioNavFor(BASE, { permissions: new Set(["menu.read"]) }, { summary: false }).flatMap((g) => g.items.map((i) => i.label))).not.toContain("Stok");
    // Brand and Struk open to store.read, as the pages do.
    expect(studioNavGroups(BASE, only("store.read")).find((g) => g.id === "more")?.items.map((i) => i.label)).toEqual(["Brand", "Struk", "Pengaturan"]);
    // The WhatsApp summary needs report.read and reach over every store (summaryAllowed).
    expect(studioNavGroups(BASE, only("report.read")).flatMap((g) => g.items.map((i) => i.label))).not.toContain("Ringkasan WA");
    expect(studioNavGroups(BASE, only("menu.read"), { summary: true }).flatMap((g) => g.items.map((i) => i.label))).not.toContain("Ringkasan WA");
    const reports = studioNavGroups(BASE, only("report.read"));
    expect(reports.find((g) => g.id === "today")?.items.map((i) => i.label)).toEqual(["Ringkasan", "Pesanan"]);
    expect(reports.find((g) => g.id === "money")?.items.map((i) => i.label)).toEqual(["Laporan", "Laporan PB1", "Laba rugi", "Shift kasir"]);
  });

  it("shows Pelanggan in Hari ini only to roles that may read CRM, so a cashier never sees it (#400, PM ordering)", () => {
    const labels = (groups: ReturnType<typeof studioNavGroups>) => groups.flatMap((g) => g.items.map((i) => i.label));
    const today = (groups: ReturnType<typeof studioNavGroups>) => groups.find((g) => g.id === "today")?.items.map((i) => i.label);
    expect(today(studioNavGroups(BASE, only("report.read", "crm.read")))).toEqual(["Ringkasan", "Pesanan", "Pelanggan"]);
    // Every permission but CRM's: no Pelanggan anywhere.
    expect(labels(studioNavGroups(BASE, (code) => !code.startsWith("crm."), { summary: true }))).not.toContain("Pelanggan");
    // The starter Kasir role, as the merchant layout builds it.
    const kasir = { permissions: new Set(STARTER_ROLES.find((r) => r.name === "Kasir")!.permissions) };
    expect(kasir.permissions.has("crm.read")).toBe(false);
    expect(labels(studioNavFor(BASE, kasir, { summary: false }))).not.toContain("Pelanggan");
  });

  it("puts Refund menunggu under Hari ini with its count, only for payment.config and only while refunds wait (#366)", () => {
    const today = (can: (code: string) => boolean, pendingRefunds?: number) => studioNavGroups(BASE, can, { pendingRefunds }).find((g) => g.id === "today");
    const owner = today(every, 3)!;
    expect(owner.items.map((i) => i.label)).toEqual(["Ringkasan", "Pesanan", "Dapur", "Pelanggan", "Reservasi", "Tutup sementara", "Refund menunggu"]);
    expect(owner.items.at(-1)).toMatchObject({ href: `${BASE}/payments#judul-refund`, icon: "refunds", badge: 3 });
    // The group carries the total, for the phone's tab bar button.
    expect(owner.badge).toBe(3);
    // Nothing waiting: no entry and no badge.
    expect(today(every, 0)!.items.map((i) => i.label)).not.toContain("Refund menunggu");
    expect(today(every, 0)!.badge).toBeUndefined();
    expect(today(every)!.items.map((i) => i.label)).not.toContain("Refund menunggu");
    // Without payment.config the count is never shown, even if one was passed.
    expect(today(only("report.read"), 3)!.items.map((i) => i.label)).toEqual(["Ringkasan", "Pesanan"]);
    expect(today(only("report.read"), 3)!.badge).toBeUndefined();
    // A cashier with payment.config alone still gets the group, holding just the refunds.
    expect(today(only("payment.config"), 2)).toMatchObject({ items: [{ label: "Refund menunggu", badge: 2 }], badge: 2 });
    // studioNavFor passes the count through.
    expect(studioNavFor(BASE, { permissions: new Set(["payment.config"]) }, { summary: false, pendingRefunds: 4 }).find((g) => g.id === "today")?.badge).toBe(4);
  });

  it("lists Saran tambahan under Menu for anyone who may read CRM, and nowhere else (#400)", () => {
    const crm = studioNavGroups(BASE, only("crm.read"));
    expect(crm.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      ["Hari ini", ["Pelanggan"]],
      ["Menu", ["Saran tambahan"]],
    ]);
    expect(crm.find((g) => g.id === "menu")?.items[0].href).toBe(`${BASE}/saran-tambahan`);
    expect(studioNavGroups(BASE, only("menu.read")).flatMap((g) => g.items.map((i) => i.label))).not.toContain("Saran tambahan");
  });

  it("marks the longest matching address as current, so Ringkasan is not current on every page", () => {
    const items = studioNavGroups(BASE, every).flatMap((g) => g.items);
    expect(currentNavHref(items, BASE)).toBe(BASE);
    expect(currentNavHref(items, `${BASE}/orders/123`)).toBe(`${BASE}/orders`);
    // Ringkasan is current only on itself: /setup is not in the nav and marks nothing (review of #204).
    expect(currentNavHref(items, `${BASE}/setup`)).toBeUndefined();
    expect(currentNavHref(items, "/admin/m/lain/menu")).toBeUndefined();
  });
});

describe("merchant layout nav wiring (review of #280)", () => {
  it("builds the nav with studioNavFor, not its own permission checks", async () => {
    const { readFileSync } = await import("node:fs");
    // Comments stripped first, so a commented-out call cannot satisfy the check (review of #286).
    const layout = readFileSync("src/app/admin/(app)/m/[merchant]/layout.tsx", "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'])\/\/.*$/gm, "$1");
    expect(layout).toMatch(/const groups = studioNavFor\(base, access, \{ summary, pendingRefunds, agent: agentOn \}\);/);
    expect(layout).not.toMatch(/studioNavGroups/);
    expect(layout).not.toMatch(/"stock\.manage"/);
  });

  it("lists Dapur for kitchen and cashier permissions only", () => {
    const labels = (...codes: string[]) => studioNavGroups(BASE, only(...codes)).flatMap((g) => g.items.map((i) => i.label));
    expect(labels("order.kitchen")).toEqual(["Dapur"]);
    expect(labels("payment.take")).toEqual(["Dapur"]);
    expect(labels("menu.read")).not.toContain("Dapur");
  });
});
