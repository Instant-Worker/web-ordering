/**
 * The small notes of QA's local smoke of 28 Oct (#622), each with a guard on the path it was found on.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { plainGroupName, voucherDeniedNote } from "@/lib/crm/group-name";
import { promoAudienceNote } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block";

vi.mock("server-only", () => ({}));
const CRM = "src/app/admin/(app)/m/[merchant]/crm";
const read = (path: string) => readFileSync(path, "utf8");

describe("a promo's group is shown by its name, not its code (#622)", () => {
  it.each([
    ["Lama tidak datang · a3ac968647e260d3", "Lama tidak datang"],
    ["Semua · 0123456789abcdef", "Semua"],
    // Reverse cases: a name staff typed stays as typed, including a dot and a short code.
    ["Pelanggan Tebet · VIP", "Pelanggan Tebet · VIP"],
    ["Kelompok · a3ac9686", "Kelompok · a3ac9686"],
    ["Pelanggan setia", "Pelanggan setia"],
  ])("%s -> %s", (name, shown) => {
    expect(plainGroupName(name)).toBe(shown);
  });

  it("undoes what oneOffName adds, for every label", async () => {
    vi.resetModules();
    const { oneOffName } = await import("@/server/crm/quick-promo");
    for (const label of ["Semua", "Lama tidak datang", "Ulang tahun bulan ini", "Pelanggan setia · lagi"]) {
      expect(plainGroupName(oneOffName(label, "kunci-apa-saja"))).toBe(label);
    }
  });

  it("is what the promo list renders", () => {
    const page = read(`${CRM}/messages/page.tsx`);
    expect(page).toContain("plainGroupName(campaign.segmentName)");
    expect(page).not.toMatch(/\{campaign\.segmentName\}/);
  });
});

describe("Kirim lagi with nobody left says so (#622)", () => {
  const state = { capDays: 7, measure: true, scheduled: false } as const;
  it.each([
    [{ audience: 0, heldOut: 4 }, "Tidak ada penerima."],
    [{ audience: 0, heldOut: 0 }, "Tidak ada penerima."],
    // Reverse cases: someone is left, so the count and the comparison group are explained as before.
    [{ audience: 3, heldOut: 0 }, /3 orang sudah disaring/],
    [{ audience: 30, heldOut: 4 }, /4 orang lagi sengaja tidak dikirimi/],
  ])("%j", (counts, expected) => {
    const note = promoAudienceNote({ ...counts, ...state });
    if (typeof expected === "string") expect(note).toBe(expected);
    else expect(note).toMatch(expected);
  });
});

describe("a Manajer who may not send sees a read-only note, not an empty heading (#622)", () => {
  it("shows the note and the heading 'Promo' when sending is closed, 'Kirim promo' when it is open", () => {
    const page = read(`${CRM}/messages/page.tsx`);
    expect(page).toContain('{canSend ? "Kirim promo" : "Promo"}');
    expect(page).toMatch(/\{!canSend && \([\s\S]{0,200}Halaman ini hanya untuk dibaca\. Mengirim promo butuh izin dari owner\./);
  });
});

describe("whom a Manajer is told to ask for a voucher (#622)", () => {
  it.each([
    ["Manajer toko", "Memberi voucher butuh izin voucher. Minta owner."],
    ["Manajer", "Memberi voucher butuh izin voucher. Minta owner."],
    // Reverse cases: anyone else may ask a manager too.
    ["Kasir", "Memberi voucher butuh izin voucher. Minta owner atau manajer."],
    [null, "Memberi voucher butuh izin voucher. Minta owner atau manajer."],
  ])("%s", (role, sentence) => {
    expect(voucherDeniedNote(role)).toBe(sentence);
  });

  it("is the one sentence the customer page and the action use", () => {
    expect(read(`${CRM}/customers/[customerId]/page.tsx`)).toContain("voucherDeniedNote(access.roleName)");
    const actions = read(`${CRM}/voucher-actions.ts`);
    expect(actions.match(/voucherDeniedNote\(access\.roleName\)/g)).toHaveLength(2);
    for (const file of [`${CRM}/customers/[customerId]/page.tsx`, `${CRM}/voucher-actions.ts`]) expect(read(file)).not.toContain("Minta owner atau manajer");
  });
});
