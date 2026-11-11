import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { eraseCustomer, identifyCustomer } from "@/server/crm/customers";
import { normalizePhone } from "@/server/crm/contact";
import { isPhoneErased, revokePhoneErased } from "@/server/crm/erased-identities";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/* #748: the owner lifts the erasure marker of one number, by typing it again; other numbers and other merchants keep theirs. */
const at = (minutes: number) => new Date(new Date("2026-11-11T05:00:00Z").getTime() + minutes * 60_000);

describe.skipIf(!testDatabaseUrl)("cabut penanda hapus (#748)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;

  beforeAll(async () => {
    db = await freshDatabase();
    menu = await seedMerchant(db, "nostro");
    other = await seedMerchant(db, "kedai-lain");
    crm = crmDb(db);
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("mencabut penanda satu nomor saja, dan nomor itu bisa jadi profil lagi", async () => {
    const [a, b] = [normalizePhone("081290010001")!, normalizePhone("081290010002")!];
    for (const [i, phone] of [a, b].entries()) {
      const made = await identifyCustomer(crm, menu.merchantId, { phone }, at(i));
      await eraseCustomer(crm, menu.merchantId, made!.customerId, null, at(i + 1));
    }
    expect(await isPhoneErased(crm, menu.merchantId, a)).toBe(true);

    expect(await revokePhoneErased(crm, menu.merchantId, a)).toBe(true);
    expect(await isPhoneErased(crm, menu.merchantId, a)).toBe(false);
    expect(await isPhoneErased(crm, menu.merchantId, b)).toBe(true);
    expect(await identifyCustomer(crm, menu.merchantId, { phone: a }, at(10))).not.toBeNull();
    expect(await identifyCustomer(crm, menu.merchantId, { phone: b }, at(11))).toBeNull();
  });

  it("nomor tanpa penanda, atau milik merchant lain, tidak mencabut apa pun", async () => {
    const phone = normalizePhone("081290010003")!;
    const made = await identifyCustomer(crm, menu.merchantId, { phone }, at(20));
    await eraseCustomer(crm, menu.merchantId, made!.customerId, null, at(21));

    expect(await revokePhoneErased(crm, other.merchantId, phone)).toBe(false);
    expect(await isPhoneErased(crm, menu.merchantId, phone)).toBe(true);
    expect(await revokePhoneErased(crm, menu.merchantId, normalizePhone("081290019999")!)).toBe(false);
  });
});
