import { createHash, randomUUID } from "node:crypto";
import { sql } from "kysely";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { eraseCustomer, identifyCustomer } from "@/server/crm/customers";
import { normalizePhone } from "@/server/crm/contact";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * Kasus uji #62 (tugas asal) — Issue #624: tamu yang datanya dihapus tidak boleh muncul lagi sebagai
 * profil tanpa nomor. Keputusan PM CRM 28 Okt 2026 + diagnosis di komentar issue.
 *
 * Diukur di origin/main 9f247bae, 2 Nov 2026:
 *   K1 merah — `eraseCustomer` tidak meninggalkan penanda hapus apa pun.
 *   K2 merah — nomor yang sama memesan lagi membuat profil aktif baru (profil hidup kembali).
 *   K3 merah — `identifyCustomer` menghidupkan profil terhapus untuk nomor yang sama.
 *   K4-K6 hijau — penjaga perilaku yang sudah benar: pesanan lama tetap dilewati, merchant lain dan
 *   tamu yang tidak dihapus tidak ikut terhalang.
 *
 * Kontrak yang diminta (dari komentar issue): tabel `crm_erased_identities (merchant_id, kind,
 * value_hash, erased_at)`, `value_hash` = HMAC-SHA256 bergaram dengan secret server (bukan SHA-256
 * polos: nomor Indonesia ruangnya kecil dan bisa dienumerasi).
 *
 * Belum diputuskan, jadi TIDAK diuji di sini: apakah "profil tanpa nomor tidak boleh ada" juga
 * melarang profil dari email saja di luar kasus hapus (butuh issue/ADR sendiri), dan bagaimana tamu
 * yang setuju mendapat profil baru dari nol (belum ada jalur UI-nya di main).
 *
 * Tidak ada kode produksi yang diubah. Jalankan dengan Node 24 dan Postgres sekali pakai:
 *   TEST_DATABASE_URL=postgres://postgres:uji@127.0.0.1:55432/uji624 npx vitest run tests/crm-erased-guest-624.test.ts
 */
const T0 = new Date("2026-11-02T05:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe.skipIf(!testDatabaseUrl)("tamu yang datanya dihapus tidak hidup lagi sebagai profil (#624)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let phoneNo = 0;
  const nextPhone = () => `08128881${String(++phoneNo).padStart(4, "0")}`;

  const apply = (snapshot: Parameters<typeof applyOrderSnapshot>[1], when: Date) =>
    applyOrderSnapshot(crm, snapshot, when, { rewardOnSale: ALWAYS_ON_SALE });

  const activeCustomers = async () =>
    crm.selectFrom("crm_customers").select("id").where("merchant_id", "=", menu.merchantId).where("status", "=", "active").execute();

  /** Every marker row of this merchant; only a hash is stored, so no number leaves the test. */
  const markers = async () =>
    sql<{ kind: string; value_hash: string }>`select kind, value_hash from crm_erased_identities where merchant_id = ${menu.merchantId}`.execute(crm).then((r) => r.rows);

  beforeAll(async () => {
    db = await freshDatabase();
    menu = await seedMerchant(db, "nostro");
    crm = crmDb(db);
  });

  afterAll(async () => {
    await db.destroy();
  });

  it("K1: hapus tamu meninggalkan penanda ber-hash saja, penanda tidak memuat nomor", async () => {
    const phone = nextPhone();
    const r = await apply(orderSnapshot(menu, { phone, email: "hapus624@example.com", name: "Rahasia", lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0));
    await eraseCustomer(crm, menu.merchantId, r.customerId!, null, at(1));

    const rows = await markers();
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("phone");
    // Bergaram: hash biasa dari nomor ini bukan yang disimpan, jadi daftar nomor tidak bisa dienumerasi.
    expect(rows[0].value_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].value_hash).not.toBe(sha256(phone));
    // Hanya hash: nomor, nama dan email tidak tersisa di baris penanda.
    const leaked = await sql<{ n: string }>`
      select count(*)::text as n from crm_erased_identities
      where merchant_id = ${menu.merchantId} and (value_hash like ${`%${phone}%`} or value_hash like ${"%Rahasia%"})
    `.execute(crm);
    expect(leaked.rows[0].n).toBe("0");
    expect(await crm.selectFrom("crm_identities").select("id").where("merchant_id", "=", menu.merchantId).where("value", "=", normalizePhone(phone)!).execute()).toEqual([]);
  });

  it("K2: nomor yang sama memesan lagi tidak membuat profil aktif, pesanannya tetap tercatat", async () => {
    const phone = nextPhone();
    const first = await apply(orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: at(10) }), at(10));
    await eraseCustomer(crm, menu.merchantId, first.customerId!, null, at(11));
    const before = (await activeCustomers()).length;

    const again = await apply(orderSnapshot(menu, { phone, lines: [{ dish: "Americano" }], at: at(12) }), at(12));
    expect(again.customerId).toBeNull();
    expect((await activeCustomers()).length).toBe(before);
    expect(await crm.selectFrom("crm_identities").select("id").where("merchant_id", "=", menu.merchantId).where("value", "=", normalizePhone(phone)!).execute()).toEqual([]);
    // Penjualan tidak hilang: pesanan baru tetap masuk laporan tanpa pemilik.
    const orders = await crm.selectFrom("crm_orders").select(["customer_id", "grand_total"]).where("merchant_id", "=", menu.merchantId).orderBy("ordered_at").execute();
    expect(orders.filter((o) => o.customer_id === null && Number(o.grand_total) > 0)).toHaveLength(1);
  });

  it("K3: identifyCustomer tidak menghidupkan profil yang sudah dihapus", async () => {
    const phone = nextPhone();
    const r = await identifyCustomer(crm, menu.merchantId, { phone }, at(20));
    await eraseCustomer(crm, menu.merchantId, r!.customerId, null, at(21));
    expect(await identifyCustomer(crm, menu.merchantId, { phone }, at(22))).toBeNull();
  });

  it("K4: tick atas pesanan lama milik profil terhapus tetap dilewati", async () => {
    const phone = nextPhone();
    const orderId = randomUUID();
    const first = await apply(orderSnapshot(menu, { orderId, phone, lines: [{ dish: "Kopi Susu" }], at: at(30) }), at(30));
    await eraseCustomer(crm, menu.merchantId, first.customerId!, null, at(31));
    const refund = await apply(orderSnapshot(menu, { orderId, phone, lines: [{ dish: "Kopi Susu" }], at: at(30), refunded: 5000 }), at(32));
    expect(refund.skipped).toBe("customer_erased");
    const people = await crm.selectFrom("crm_customers").select(["id", "status"]).where("merchant_id", "=", menu.merchantId).execute();
    expect(people.filter((p) => p.status === "erased" && p.id === first.customerId)).toHaveLength(1);
    expect(await crm.selectFrom("crm_identities").select("id").where("merchant_id", "=", menu.merchantId).where("value", "=", normalizePhone(phone)!).execute()).toEqual([]);
  });

  it("K5: penanda hapus satu merchant tidak menghalangi nomor yang sama di merchant lain", async () => {
    const other = await seedMerchant(db, "nostro-lain");
    const phone = nextPhone();
    const mine = await apply(orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: at(40) }), at(40));
    await eraseCustomer(crm, menu.merchantId, mine.customerId!, null, at(41));
    const theirs = await apply(orderSnapshot(other, { phone, lines: [{ dish: "Kopi Susu" }], at: at(42) }), at(42));
    expect(theirs.customerId).not.toBeNull();
    expect(theirs.skipped).toBeUndefined();
  });

  it("K6: tamu yang tidak dihapus tetap mendapat profil dan poin seperti biasa", async () => {
    const phone = nextPhone();
    const r = await apply(orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: at(50) }), at(50));
    expect(r.customerId).not.toBeNull();
    expect(r.pointsDelta).toBeGreaterThan(0);
    expect(await crm.selectFrom("crm_identities").select("kind").where("merchant_id", "=", menu.merchantId).where("value", "=", normalizePhone(phone)!).execute()).toEqual([{ kind: "phone" }]);
  });

  it("K7: nomor yang dihapus dikenali sebagai terhapus, bukan sebagai nomor salah (review #740)", async () => {
    const phone = nextPhone();
    const r = await apply(orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: at(60) }), at(60));
    const e164 = normalizePhone(phone)!;
    const { isPhoneErased } = await import("@/server/crm/erased-identities");
    expect(await isPhoneErased(crm, menu.merchantId, e164)).toBe(false);
    await eraseCustomer(crm, menu.merchantId, r.customerId!, null, at(61));
    expect(await isPhoneErased(crm, menu.merchantId, e164)).toBe(true);
    expect(await isPhoneErased(crm, menu.merchantId, "+6281200000000")).toBe(false);
  });

  it("K8: hapus pelanggan mengosongkan sesi tamu dan kode OTP terpakai nomor itu saja (#748)", async () => {
    const phone = nextPhone();
    const other = nextPhone();
    const r = await apply(orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: at(70) }), at(70));
    const e164 = normalizePhone(phone)!;
    const otherE164 = normalizePhone(other)!;
    for (const p of [e164, otherE164]) {
      await sql`insert into crm_guest_sessions (merchant_id, phone, token_hash, expires_at) values (${menu.merchantId}, ${p}, ${sha256(randomUUID())}, ${at(9999)})`.execute(crm);
      await sql`insert into crm_phone_otps (merchant_id, phone, code_hash, expires_at, consumed_at) values (${menu.merchantId}, ${p}, ${sha256(randomUUID())}, ${at(9999)}, ${at(60)})`.execute(crm);
    }
    // A code still open for the erased number survives, so Counter can finish a check in progress (V8).
    await sql`insert into crm_phone_otps (merchant_id, phone, code_hash, expires_at) values (${menu.merchantId}, ${e164}, ${sha256(randomUUID())}, ${at(9999)})`.execute(crm);
    await eraseCustomer(crm, menu.merchantId, r.customerId!, null, at(71));
    const left = async (table: "crm_guest_sessions" | "crm_phone_otps") =>
      (await sql<{ phone: string }>`select phone from ${sql.table(table)} where merchant_id = ${menu.merchantId}`.execute(crm)).rows.map((x) => x.phone);
    expect(await left("crm_guest_sessions")).toEqual([otherE164]);
    expect((await left("crm_phone_otps")).sort()).toEqual([e164, otherE164].sort());
  });
});
