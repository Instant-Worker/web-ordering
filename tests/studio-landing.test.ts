import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { studioLandingHref } from "@/lib/studio/nav";

const BASE = "/admin/m/kedai";
const only = (...codes: string[]) => (code: string) => codes.includes(code);
const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

describe("where the merchant's address sends staff who may not read sales (#548)", () => {
  it("sends a role with only CRM permissions to Pelanggan, not to the sign-up steps", () => {
    expect(studioLandingHref(BASE, only("crm.read", "crm.campaign"))).toBe(`${BASE}/crm`);
  });

  it("keeps menu, then stores, first for the roles that had them", () => {
    expect(studioLandingHref(BASE, only("menu.read", "store.read", "crm.read"))).toBe(`${BASE}/menu`);
    expect(studioLandingHref(BASE, only("store.read", "crm.read"))).toBe(`${BASE}/stores`);
  });

  it("finds any other page the nav lists, and nothing for no permission", () => {
    expect(studioLandingHref(BASE, only("payment.config"))).toBe(`${BASE}/payments`);
    expect(studioLandingHref(BASE, only())).toBeNull();
  });

  it("is what the home page and the sign-up step's link use, so neither points back at itself", () => {
    expect(read("src/app/admin/(app)/m/[merchant]/page.tsx")).toContain("studioLandingHref(");
    expect(read("src/app/admin/(app)/mulai/[merchant]/page.tsx")).toContain("studioLandingHref(");
  });
});
