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

  it("says Kirim pesan goes out on WhatsApp and email, and no other tab carries a second line (#407 persona test, QA N2 on #673)", () => {
    expect(tabs.filter((t) => t.hint).map((t) => [t.label, t.hint])).toEqual([["Kirim pesan", "lewat WhatsApp & email"]]);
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
    // No poin at all for a stamp card: the tab is "Stempel & hadiah", at the same address (PM CRM on #604).
    expect(labels.filter((l) => /poin/i.test(l))).toEqual([]);
    expect(stampTabs.find((t) => t.href === `${BASE}/program`)?.label).toBe("Stempel & hadiah");
    const hit = currentCrmTab(stampTabs, `${BASE}/vouchers`);
    expect([hit?.tab.label, hit?.section?.label]).toEqual(["Stempel & hadiah", "Voucher"]);
    // Points mode, and a caller that does not know the mode, keep the old names (reverse case).
    expect(crmTabs(BASE, "points")).toEqual(tabs);
  });
});

describe("the rules tab's name and the browser titles follow the mode (PM CRM on #604)", () => {
  it.each([
    ["stamps", "Stempel & hadiah"],
    ["points", "Poin & hadiah"],
  ])("%s → %s", async (mode, label) => {
    const { programTabLabel } = await import("@/lib/studio/crm-tabs");
    expect(programTabLabel(mode)).toBe(label);
  });

  it("titles Poin & hadiah and Riwayat poin from the merchant's mode, and says the name where it links there", async () => {
    const { readFileSync } = await import("node:fs");
    const crm = "src/app/admin/(app)/m/[merchant]/crm";
    const program = readFileSync(`${crm}/program/page.tsx`, "utf8");
    expect(program).toContain("return { title: `${programTabLabel(mode)} · Servana Studio` };");
    expect(program).toContain("<h1>{programTabLabel(program.mode)}</h1>");
    expect(program).toContain('export async function generateMetadata({ params }: { params: Promise<{ merchant: string }> }): Promise<Metadata> {');
    const history = readFileSync(`${crm}/reports/points/page.tsx`, "utf8");
    expect(history).toContain("return { title: `${loyaltyWords(mode).history} · Servana Studio` };");
    expect(history).toContain('export async function generateMetadata({ params }: { params: Promise<{ merchant: string }> }): Promise<Metadata> {');
    const { loyaltyWords } = await import("@/server/crm/labels");
    expect(loyaltyWords("stamps").history).toBe("Riwayat stempel");
    expect(loyaltyWords("points").history).toBe("Riwayat poin");
    expect(readFileSync(`${crm}/_ui/QuickPromo.tsx`, "utf8")).toContain("Ubah di {screen.programLabel}");
    expect(readFileSync(`${crm}/customers/[customerId]/page.tsx`, "utf8")).toContain("Beri voucher dari {programTabLabel(mode)}");
  });
});
