import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { monthNumbers } from "@/server/crm/month-summary";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const now = new Date("2026-10-19T05:00:00Z");

describe.skipIf(!testDatabaseUrl)("Issue #710: satu bill 3 ronde = returning 0", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const apply = (snapshot: any, when: Date) => applyOrderSnapshot(crm, snapshot, when, { rewardOnSale: ALWAYS_ON_SALE });

  it("pelanggan baru dengan 1 bill 3 ronde → returning = 0", async () => {
    const menu = await seedMerchant(db, "issue-710-a");
    const phone = "081394000001";
    // 3 ronde dalam 1 bill (sama bill_ref), bulan berjalan
    const bill = randomUUID();
    for (const minute of [0, 5, 10]) {
      const snap = orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: new Date(`2026-10-${String(5 + minute).padStart(2, '0')}T05:00:00Z`) });
      snap.billId = bill;
      await apply(snap, new Date(`2026-10-${String(5 + minute).padStart(2, '0')}T05:00:00Z`));
    }
    const all = await monthNumbers(crm, menu.merchantId, now);
    console.log("current:", all.current);
    // Harapan: buyers=1, returning=0 (karena 1 bill = 1 kunjungan)
    expect(all.current.buyers).toBe(1);
    expect(all.current.returning).toBe(0);
  });

  it("pelanggan dengan 2 bill terpisah → returning = 1", async () => {
    const menu = await seedMerchant(db, "issue-710-b");
    const phone = "081394000002";
    // Bill pertama
    const bill1 = randomUUID();
    const snap1 = orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: new Date("2026-10-05T05:00:00Z") });
    snap1.billId = bill1;
    await apply(snap1, new Date("2026-10-05T05:00:00Z"));
    // Bill kedua (berbeda bill_ref)
    const bill2 = randomUUID();
    const snap2 = orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: new Date("2026-10-10T05:00:00Z") });
    snap2.billId = bill2;
    await apply(snap2, new Date("2026-10-10T05:00:00Z"));
    const all = await monthNumbers(crm, menu.merchantId, now);
    console.log("current:", all.current);
    expect(all.current.buyers).toBe(1);
    expect(all.current.returning).toBe(1); // 2 bill terpisah = 2 kunjungan = returning
  });
});
