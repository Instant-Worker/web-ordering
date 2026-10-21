import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { canSeeFullContact, contactView, mayExportCustomers } from "@/app/admin/(app)/m/[merchant]/crm/_lib/contact";
import { contactFor, maskStaffEmail, maskStaffPhone } from "@/server/crm/contact";
import { getCustomer, identifyCustomer, listCustomers } from "@/server/crm/customers";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { STARTER_ROLES } from "@/server/staff/roles";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const CRM_UI = "src/app/admin/(app)/m/[merchant]/crm";
const role = (...codes: string[]) => ({ permissions: new Set(codes) });

describe("who sees customer contact in full (#550, UU PDP)", () => {
  it("masks it for staff who may only read CRM, shows it to staff who change or message customers", () => {
    expect(contactView(role("crm.read"))).toBe("masked");
    expect(contactView(role("crm.read", "crm.write"))).toBe("full");
    expect(contactView(role("crm.read", "crm.campaign"))).toBe("full");
    expect(canSeeFullContact({ isPlatformAdmin: true, permissions: new Set<string>() })).toBe(true);
  });

  it("masks a number to its first and last four digits and an email to its first letter", () => {
    expect(maskStaffPhone("+6281234565678")).toBe("0812****5678");
    expect(maskStaffPhone("+6591234567")).toBe("+6591****4567");
    expect(maskStaffPhone("+62812")).toBe("****");
    expect(maskStaffEmail("jamal@gmail.com")).toBe("j***@gmail.com");
    expect(maskStaffEmail("broken")).toBe("***");
    // One full form on every screen and in the file (#551).
    expect(contactFor("phone", "+6281234565678", "full")).toBe("0812-3456-5678");
  });

  it("lets only the owner, or platform support, download customers", () => {
    expect(mayExportCustomers({ viaPlatform: false, owner: true })).toBe(true);
    expect(mayExportCustomers({ viaPlatform: true, owner: false })).toBe(true);
    expect(mayExportCustomers({ viaPlatform: false, owner: false })).toBe(false);
  });

  it("asks the same question in the export route and before showing each download button", () => {
    const route = read(`${CRM_UI}/reports/export/route.ts`);
    expect(route.indexOf("customerExportAllowed(")).toBeGreaterThan(-1);
    expect(route.indexOf("customerExportAllowed(")).toBeLessThan(route.indexOf("memberReportCsv("));
    expect(route).toContain("status: 403");
    // The file shows contact as the screen did: the "Tampilkan kontak lengkap" choice, for those allowed (review of #559).
    expect(route).toContain("fullContactAllowed(context.access, wantsFullContact(search))");
    for (const page of [`${CRM_UI}/customers/page.tsx`, `${CRM_UI}/reports/page.tsx`, `${CRM_UI}/reports/points/page.tsx`]) {
      expect(read(page), page).toContain("mayExport &&");
    }
  });

  it("has the customer pages ask the queries to mask, instead of masking only what they draw", () => {
    expect(read(`${CRM_UI}/customers/page.tsx`)).toMatch(/listCustomers\([^)]*contact: view/);
    expect(read(`${CRM_UI}/customers/[customerId]/page.tsx`)).toMatch(/getCustomer\([^)]*storeScope, view\)/);
  });

  it("gives a new merchant's Manajer toko read-only CRM, and leaves existing roles alone", () => {
    const manager = STARTER_ROLES.find((r) => r.name === "Manajer toko")!;
    expect(manager.permissions).toContain("crm.read");
    for (const code of ["crm.write", "crm.campaign", "crm.points_adjust"]) expect(manager.permissions).not.toContain(code);
    // Migration 0014 gave existing merchants their roles; it is never edited to add crm.read (D9).
    expect(read("db/migrations/0014_staff_invites.sql")).not.toContain("crm.read");
  });
});

describe.skipIf(!testDatabaseUrl)("masked customers from the queries (#550)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  const T0 = new Date("2026-10-20T04:00:00Z");

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "kedai-pdp");
    await identifyCustomer(crm, menu.merchantId, { phone: "0812-3456-5678", email: "rina.putri@gmail.com", name: "Rina Putri" }, T0);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("finds a customer by the full number for a reader, and returns no raw phone or email", async () => {
    const found = await listCustomers(crm, menu.merchantId, { search: "081234565678", contact: "masked" });
    expect(found.total).toBe(1);
    expect(found.items[0]).toMatchObject({ name: "Rina Putri", phone: "0812****5678", email: "r***@gmail.com" });
    const payload = JSON.stringify(found);
    for (const raw of ["6281234565678", "81234565678", "3456", "rina.putri"]) expect(payload).not.toContain(raw);

    const id = found.items[0].id;
    const detail = await getCustomer(crm, menu.merchantId, id, T0, null, "masked");
    expect(detail!.identities.map((i) => i.value).sort()).toEqual(["0812****5678", "r***@gmail.com"]);
    expect(JSON.stringify(detail)).not.toMatch(/6281234565678|rina\.putri/);
  });

  it("returns the stored contact to staff who may see it", async () => {
    const found = await listCustomers(crm, menu.merchantId, { search: "Rina", contact: "full" });
    expect(found.items[0]).toMatchObject({ phone: "+6281234565678", email: "rina.putri@gmail.com" });
  });
});
