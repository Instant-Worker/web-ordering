/**
 * Kasus uji #612 — kolom nomor HP staf (opsional) di Studio untuk anomali perolehan poin.
 *
 * Diukur di origin/main 77328a58, 3 Nov 2026: Studio tidak punya kolom nomor HP staf, dan
 * `staffNumbers()` (`src/server/anomaly/shifts.ts`) hanya mengenal nomor cabang serta nomor penerima
 * ringkasan harian. Staf yang bukan penerima ringkasan karena itu tidak dikenal, jadi nomornya yang
 * mendapat poin tidak pernah memicu `staff_number_earn`. K1-K4 merah di main hari ini; K5 hijau dan
 * harus tetap hijau.
 *
 * Kontrak yang dikunci di sini:
 * - kolomnya opsional: boleh kosong, dan mengosongkannya menghapus nomornya;
 * - nomornya disimpan ternormalisasi (+62…), seperti nomor lain di Servana;
 * - yang jelas bukan nomor ditolak, tidak disimpan diam-diam;
 * - begitu diisi, nomor itu ikut jadi sinyal `staff_number_earn`, dan tetap disamarkan di laporan.
 *
 * Tidak ada kode produksi yang diubah.
 */
import { randomUUID } from "node:crypto";
import { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { maskPhone } from "@/server/crm/contact";
import { scoreClosedShiftSafely } from "@/server/anomaly/shifts";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const staff = await import("@/server/staff/staff");

describe.skipIf(!testDatabaseUrl)("nomor HP staf opsional (#612)", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let storeId: string;
  let deviceId: string;
  let owner: { merchantId: string; membershipId: string };
  let dewi: string;
  let rina: string;
  let kasirRole: string;
  let seq = 0;

  const DEWI_PHONE = "+62 812-3456-7890";
  const DEWI_NORMAL = "+6281234567890";

  /** A staff member the owner invited and who accepted, as Studio's daftar staf sees them. */
  async function person(name: string): Promise<string> {
    const user = await db
      .insertInto("users")
      .values({ email: `${name.toLowerCase()}-${randomUUID().slice(0, 8)}@nostro.test`, full_name: name })
      .returning("id")
      .executeTakeFirstOrThrow();
    return (
      await db
        .insertInto("memberships")
        .values({ user_id: user.id, merchant_id: merchantId, role_id: kasirRole, status: "active" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  }

  /** Studio's own view of the column: `listStaff` is what the staf page renders. */
  const phoneOf = async (membershipId: string) => {
    const list = (await staff.listStaff(db, merchantId)) as unknown as { membershipId: string; phone?: string | null }[];
    return list.find((m) => m.membershipId === membershipId)?.phone ?? null;
  };

  /** The same edit Studio's form posts: role, stores, and the optional phone next to them. */
  const savePhone = async (membershipId: string, phone: string) => {
    // A variable, not a literal, so the test still compiles while `phone` is not in the input type yet.
    const input = { roleId: kasirRole, storeIds: null, phone };
    await staff.updateMember(db, owner, membershipId, input);
  };

  /**
   * A closed shift whose cashier gave one order the number, one order earning for that number: enough
   * for `staff_number_earn` (a staff number on one order) and under the line for `number_earn_repeat`.
   */
  async function earningShift(customerPhone: string): Promise<string> {
    seq += 1;
    const date = `2026-10-${String(seq).padStart(2, "0")}`;
    const openedAt = new Date(`${date}T08:00:00+07:00`);
    const shiftId = (
      await db
        .insertInto("cashier_shifts")
        .values({
          store_id: storeId,
          device_id: deviceId,
          opened_by: rina,
          opening_cash: 500_000,
          business_date: date,
          opened_at: openedAt,
          status: "closed",
          closed_by: rina,
          closed_at: new Date(openedAt.getTime() + 7 * 3600_000),
          expected_cash: 500_000,
          counted_cash: 500_000,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const orderId = (
      await db
        .insertInto("orders")
        .values({
          merchant_id: merchantId,
          store_id: storeId,
          source: "console",
          device_id: deviceId,
          channel: "takeaway",
          business_date: date,
          order_no: `T-612-${seq}`,
          subtotal: 40_000,
          grand_total: 40_000,
          status: "completed",
          payment_status: "paid",
          created_by: rina,
          shift_id: shiftId,
          customer_phone: customerPhone,
          placed_at: new Date(openedAt.getTime() + 30 * 60_000),
          rounding_mode: "none",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto("counter_customer_number_events")
      .values({ merchant_id: merchantId, store_id: storeId, order_id: orderId, shift_id: shiftId, source: "lookup", membership_id: rina, device_id: deviceId })
      .execute();
    await scoreClosedShiftSafely(db, merchantId, shiftId);
    return shiftId;
  }

  const signalsOf = async (shiftId: string) => {
    const row = await db.selectFrom("shift_anomalies").select(["reasons", "metrics"]).where("shift_id", "=", shiftId).executeTakeFirstOrThrow();
    const reasons = row.reasons as unknown as { signal: string; text: string }[];
    return { reasons, metrics: row.metrics };
  };

  beforeAll(async () => {
    db = await freshDatabase();
    const account = await createMerchantAccount(db, {
      businessName: "Nostro Cafe",
      fullName: "Andi Pemilik",
      email: "andi@nostro.test",
      password: "pemilik-rahasia-1",
    });
    if (!account.ok) throw new Error("sign-up failed");
    const membership = await db
      .selectFrom("memberships")
      .select(["id", "merchant_id"])
      .where("user_id", "=", account.userId)
      .executeTakeFirstOrThrow();
    merchantId = membership.merchant_id;
    owner = { merchantId, membershipId: membership.id };
    storeId = (await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow()).id;
    kasirRole = (await db.selectFrom("roles").select("id").where("merchant_id", "=", merchantId).where("name", "=", "Kasir").executeTakeFirstOrThrow()).id;
    deviceId = (
      await db.insertInto("ordering_devices").values({ store_id: storeId, type: "console", code: "POS-01", name: "Kasir 1", status: "active" }).returning("id").executeTakeFirstOrThrow()
    ).id;
    await db.insertInto("crm_programs").values({ merchant_id: merchantId }).execute();
    dewi = await person("Dewi");
    rina = await person("Rina");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("K1 nomor HP staf tersimpan ternormalisasi dari form staf Studio", async () => {
    await savePhone(dewi, DEWI_PHONE);
    expect(await phoneOf(dewi)).toBe(DEWI_NORMAL);
  });

  it("K2 kolom opsional: dikosongkan, nomornya hilang", async () => {
    await savePhone(dewi, DEWI_PHONE);
    await savePhone(dewi, "");
    expect(await phoneOf(dewi)).toBeNull();
  });

  it("K3 yang bukan nomor ditolak, tidak disimpan diam-diam", async () => {
    await savePhone(dewi, "");
    await expect(savePhone(dewi, "bukan-nomor")).rejects.toThrow(staff.StaffError);
    expect(await phoneOf(dewi)).toBeNull();
  });

  it("K4 nomor staf yang diisi memicu staff_number_earn dan tetap disamarkan", async () => {
    await savePhone(dewi, DEWI_PHONE);
    const { reasons, metrics } = await signalsOf(await earningShift(DEWI_NORMAL));
    const found = reasons.filter((r) => r.signal === "staff_number_earn");
    expect(found).toHaveLength(1);
    for (const r of found) expect(r.text).toContain(maskPhone(DEWI_NORMAL));
    expect(JSON.stringify(reasons) + JSON.stringify(metrics)).not.toContain("81234567890");
  });

  it("K5 staf tanpa nomor tidak mengubah apa pun: satu pesanan ke nomornya bukan sinyal", async () => {
    await savePhone(dewi, "");
    const { reasons } = await signalsOf(await earningShift(DEWI_NORMAL));
    expect(reasons.map((r) => r.signal)).not.toContain("staff_number_earn");
  });
});
