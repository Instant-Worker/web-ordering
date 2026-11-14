import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { personas, personaPermission, SLOT_RULES } = await import("@/server/agent/personas");

/*
 * Guards on what every persona is told and may call (AGT-00 unit 7). They read the definitions, not a model: a
 * persona that loses the slot rule, gains a tool it should not have, or writes digits into its own instructions fails here.
 */
describe("every persona", () => {
  const all = Object.values(personas);

  it("carries the slot rules, so the model never types a figure", () => {
    for (const p of all) expect(p.instructions).toContain(SLOT_RULES);
  });

  it("has an id equal to its key, a name and instructions in Indonesian that say it only reads", () => {
    for (const [key, p] of Object.entries(personas)) {
      expect(p.id).toBe(key);
      expect(p.name).toBeTruthy();
      expect(p.instructions).toMatch(/hanya membaca/);
    }
  });

  it("Pajak sends the owner to a tax consultant and gives a projection only as an estimate", () => {
    expect(personas.pajak.instructions).toMatch(/konsultan pajak/);
    expect(personas.pajak.instructions).toMatch(/bukan angka resmi/);
    expect(personas.pajak.instructions).toMatch(/selalu kamu sebut estimasi/);
    expect(Object.keys(personas.pajak.tools)).toEqual(["tax_pb1_recap", "tax_pb1_projection"]);
  });

  it("Kasir reads payments only and sends shift and approval questions to Studio", () => {
    expect(Object.keys(personas.kasir.tools)).toEqual(["reports_payments"]);
    expect(personas.kasir.instructions).toMatch(/tidak mengembalikan uang/);
    expect(personas.kasir.instructions).toMatch(/belum punya data selisih kas/);
  });

  it("CRM needs crm.read, sees counts only and does not message customers", () => {
    expect(personaPermission("crm")).toBe("crm.read");
    expect(personaPermission("keuangan")).toBe("report.read");
    expect(Object.keys(personas.crm.tools)).toEqual(["reports_crm_month"]);
    expect(personas.crm.instructions).toMatch(/tidak pernah nama, nomor telepon, atau email/);
    expect(personas.crm.instructions).toMatch(/tidak mengirim pesan/);
  });

  it("Owner reads three existing report tools and leaves tax, customers and payment methods to their own assistants", () => {
    expect(Object.keys(personas.owner.tools)).toEqual(["facts_daily", "reports_sales", "reports_orders_status"]);
    expect(personas.owner.instructions).toMatch(/punya asisten sendiri/);
    expect(personaPermission("owner")).toBe("report.read");
  });

  it("Onboarding reads menu counts only, never writes or invents, and sends documents to Studio's Impor menu", () => {
    expect(personaPermission("onboarding")).toBe("menu.read");
    expect(Object.keys(personas.onboarding.tools)).toEqual(["reports_menu_status"]);
    expect(personas.onboarding.instructions).toMatch(/tidak pernah mengarang nama hidangan, harga, atau foto/);
    expect(personas.onboarding.instructions).toMatch(/Impor menu/);
    expect(personas.onboarding.instructions).toMatch(/tidak ada yang tersimpan sebelum pemilik menekan simpan/);
  });

  it("Operasional reads order counts only and says what it cannot see (timing, queue, stock)", () => {
    expect(Object.keys(personas.operasional.tools)).toEqual(["reports_orders_status"]);
    expect(personas.operasional.instructions).toMatch(/tidak mengubah status pesanan/);
    expect(personas.operasional.instructions).toMatch(/belum punya data waktu penyiapan/);
  });

  it("holds only read tools: none of its tool ids writes, pays or refunds", () => {
    for (const p of all) {
      for (const id of Object.keys(p.tools)) expect(id).toMatch(/^(reports|facts|tax)_/);
    }
  });
});
