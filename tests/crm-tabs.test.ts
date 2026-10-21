import { describe, expect, it } from "vitest";
import { crmTabs, currentCrmTab } from "@/lib/studio/crm-tabs";

const BASE = "/admin/m/kedai/crm";
const tabs = crmTabs(BASE);
const at = (path: string) => {
  const hit = currentCrmTab(tabs, `${BASE}${path}`);
  return hit ? [hit.tab.label, hit.section?.label ?? null] : null;
};

describe("CRM tabs (#400)", () => {
  it("has the five tabs of the approved design, in order", () => {
    expect(tabs.map((t) => t.label)).toEqual(["Ringkasan", "Daftar pelanggan", "Poin & hadiah", "Kirim pesan", "Penilaian tamu"]);
  });

  it("puts every older page under one tab, and Ringkasan only on itself", () => {
    expect(at("")).toEqual(["Ringkasan", null]);
    expect(at("/customers")).toEqual(["Daftar pelanggan", "Pelanggan"]);
    expect(at("/customers/0f6c5e9e-0000-4000-8000-000000000001")).toEqual(["Daftar pelanggan", "Pelanggan"]);
    expect(at("/reports")).toEqual(["Daftar pelanggan", "Laporan pelanggan"]);
    expect(at("/program")).toEqual(["Poin & hadiah", "Aturan poin"]);
    expect(at("/vouchers")).toEqual(["Poin & hadiah", "Voucher"]);
    expect(at("/win-campaigns")).toEqual(["Poin & hadiah", "Kartu gosok & hadiah"]);
    expect(at("/messages")).toEqual(["Kirim pesan", "Pesan"]);
    expect(at("/segments")).toEqual(["Kirim pesan", "Kelompok pelanggan"]);
    expect(at("/feedback")).toEqual(["Penilaian tamu", null]);
  });

  it("says Kirim pesan goes out on WhatsApp, and no other tab carries a second line (#407 persona test)", () => {
    expect(tabs.filter((t) => t.hint).map((t) => [t.label, t.hint])).toEqual([["Kirim pesan", "lewat WhatsApp"]]);
  });

  it("keeps both reports under one tab, with the points report as its own section (review of #407)", () => {
    expect(at("/reports/points")).toEqual(["Daftar pelanggan", "Riwayat poin"]);
  });

  it("marks nothing outside the CRM pages", () => {
    expect(currentCrmTab(tabs, "/admin/m/kedai/saran-tambahan")).toBeNull();
    expect(currentCrmTab(tabs, "/admin/m/lain/crm/customers")).toBeNull();
    expect(at("/customersx")).toBeNull();
  });

  it("names the programme's sections in stempel for a stamp programme (#557 QA S4)", () => {
    const stampTabs = crmTabs(BASE, "stamps");
    const labels = stampTabs.flatMap((t) => [t.label, ...t.sections.map((s) => s.label)]);
    expect(labels).toContain("Aturan stempel");
    expect(labels).toContain("Riwayat stempel");
    expect(labels.filter((l) => /poin/i.test(l))).toEqual(["Poin & hadiah"]);
    // Points mode, and a caller that does not know the mode, keep the old names (reverse case).
    expect(crmTabs(BASE, "points")).toEqual(tabs);
  });
});
