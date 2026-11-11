import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, listCustomers, recordConsent, updateProfile } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { addTestCustomer, listTestCustomers, onTestList, testReachText } from "@/server/crm/test-customers";
import type { TestList } from "@/server/crm/contracts";
import { crmOverview } from "@/server/crm/reports";
import { monthNumbers } from "@/server/crm/month-summary";
import {
  listMemberReport,
  listPointLedger,
  memberReportCsv,
  parseMemberFilters,
  pointLedgerCsv,
  pointsSummary,
} from "@/server/crm/member-report";
import { countSegment, refreshSegment, sampleSegment, saveSegment } from "@/server/crm/segments";
import { promoAudience, withoutPromoConsent } from "@/server/crm/audience";
import { campaignReport, dispatchDueMessages, enqueueMessage, getTemplate, listCampaigns, runDueCampaigns, saveCampaign, saveTemplate, type MessageSender, type OutgoingMessage } from "@/server/crm/messaging";
import { promoSendState } from "@/server/crm/quick-promo";
import { reachRefusal, scheduleCampaign } from "@/server/crm/send-reach";
import { waGuardConfig } from "@/server/crm/wa-guard";
import { promoRecipientsText, promoSendNowLabel, promoTestNote } from "@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block";
import { issueVoucher, listVoucherPrograms, saveVoucherProgram } from "@/server/crm/vouchers";
import { listSuggestions, refreshSuggestions } from "@/server/crm/suggestions";
import { loadTestList } from "@/server/crm-bridge";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu, allWroteFirst } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * Test customers (#630 part 1, ADR-079): the owner adds one in Studio so QA can try promos, email and
 * unsubscribe on production. Each path that counts, lists, exports or segments customers leaves them
 * out, a promo send reaches them, and delivery writes to one only at an address on the owner's test
 * list. One guard per path: each test compares a figure before and after a test customer appears.
 */

const T0 = new Date("2026-10-20T04:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const env = { CRM_UNSUBSCRIBE_SECRET: "d".repeat(40), SITE_URL: "https://servana.example.id" };

class Capture implements MessageSender {
  readonly channels = ["email", "whatsapp"] as const;
  readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.push(message);
    return { providerMessageId: `cap-${this.sent.length}` };
  }
}

describe("the owner's test list", () => {
  const list: TestList = { phones: new Set(["+6281299990001"]), emails: new Set(["owner@kedai.test"]) };
  it("passes only an address on the list, on its own channel, and nothing without a list", () => {
    expect(onTestList(list, "whatsapp", "+6281299990001")).toBe(true);
    expect(onTestList(list, "email", "Owner@Kedai.test")).toBe(true);
    expect(onTestList(list, "whatsapp", "+6281299990002")).toBe(false);
    expect(onTestList(list, "email", "+6281299990001")).toBe(false);
    expect(onTestList(list, "sms", "+6281299990001")).toBe(false);
    expect(onTestList(list, "whatsapp", null)).toBe(false);
    expect(onTestList(null, "whatsapp", "+6281299990001")).toBe(false);
  });
});

// PM CRM, 29 Oct: the row names the channel, and offers the way to delete one.
describe("a test customer's row names the channel and links to delete (PM CRM, 29 Oct)", () => {
  it("says what each address gets, by promo consent and the owner's list", () => {
    expect(testReachText("email", true, true)).toBe("menerima promo email");
    expect(testReachText("whatsapp", true, true)).toBe("menerima promo WhatsApp");
    expect(testReachText("email", true, false)).toBe("tidak menerima promo email, tidak ada di daftar uji");
    expect(testReachText("whatsapp", false, true)).toBe("belum setuju promo WhatsApp");
    expect(testReachText("email", false, false)).toBe("belum setuju promo email, tidak ada di daftar uji");
  });

  it("links each row to the customer's page with the erase section asked open", () => {
    const row = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/TestCustomers.tsx", "utf8");
    expect(row).toMatch(/href=\{`\/admin\/m\/\$\{slug\}\/crm\/customers\/\$\{c\.id\}\?hapus=1#hapus-data`\}[^>]*aria-label=\{`Hapus pelanggan uji /);
  });
});

describe("Tambah pelanggan uji is the Owner's only (source guard)", () => {
  it("checks the Owner role in the action and shows the form to the Owner only", () => {
    const actions = readFileSync("src/app/admin/(app)/m/[merchant]/crm/actions.ts", "utf8");
    const action = actions.slice(actions.indexOf("export async function addTestCustomerAction"));
    const body = action.slice(0, action.indexOf("\n}\n"));
    expect(body).toMatch(/isOwner\(getDb\(\), merchantId, access\.membershipId\)/);
    // An Owner limited to some stores may not add one: a test customer is the whole merchant's (QA T3 on #640).
    expect(body).toMatch(/async \(\{ crm, merchantId, access, storeScope \}\)/);
    expect(body).toMatch(/if \(storeScope\) throw new InputError\(/);
    const page = readFileSync("src/app/admin/(app)/m/[merchant]/crm/customers/page.tsx", "utf8");
    expect(page).toMatch(/const tests = owner && !storeScope \?/);
    expect(page).toMatch(/\{tests && <TestCustomers /);
  });
});

describe("the promo screen counts guests, and says the test customers apart (QA T2 on #640)", () => {
  it("keeps the chip and the button on guests, sends to test customers alone, and names them on their own line", () => {
    const screen = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_lib/promo.ts", "utf8");
    expect(screen).toMatch(/audience: counted\.audience,/);
    expect(screen).toMatch(/tests: counted\.tests,/);
    const sheet = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/QuickPromo.tsx", "utf8");
    expect(sheet).toMatch(/const audience = measure \? counts\.audience : counts\.audience \+ counts\.heldOut;/);
    expect(sheet).toMatch(/promoSendBlock\(\{[^}]*audience: audience \+ counts\.tests,/);
    expect(sheet).toMatch(/\{counts\.tests > 0 && <p[^>]*>\{promoTestNote\(counts\.tests, audience\)\}<\/p>\}/);
    expect(promoTestNote(2, 5)).toBe("Juga dikirim ke 2 pelanggan uji, tidak ikut dihitung. Pesannya hanya sampai ke alamat di daftar uji.");
    // No guest matches: plain words for a send that still goes, never "Tidak ada penerima" over "ke 0 orang" (#640).
    expect(promoTestNote(2, 0)).toBe("Belum ada tamu yang cocok. Salinan uji tetap dikirim ke 2 pelanggan uji, hanya ke alamat di daftar uji.");
    expect(sheet).toMatch(/\{!\(counts\.tests > 0 && audience === 0 && !sendAt\) && \(/);
    expect(sheet).toMatch(/: promoSendNowLabel\(audience, counts\.tests\)\}/);
    expect(promoSendNowLabel(0, 2)).toBe("Kirim sekarang ke 2 pelanggan uji");
    // The toast after Kirim names the test copies too, never "0 orang" (Hermes on #640).
    expect(promoRecipientsText(0, 2)).toBe("2 pelanggan uji");
    expect(promoRecipientsText(3, 2)).toBe("3 orang");
    expect(sheet).toMatch(/Promo dijadwalkan untuk \$\{promoRecipientsText\(result\.audience, result\.tests\)\}/);
    expect(sheet).toMatch(/toast\.sending\(result\.campaignId, result\.audience, result\.tests, channel\)/);
    const toast = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/SendToast.tsx", "utf8");
    expect(toast).toMatch(/startedText\(promoRecipientsText\(result\.recipients \|\| toast\.audience \|\| 0, toast\.tests\), toast\.channel\)/);
    expect(toast).toMatch(/`Mengirim ke \$\{promoRecipientsText\(toast\.audience, toast\.tests\)\}…`/);
    // The member-voucher path never asserts identifyCustomer's result non-null (Hermes on #640).
    expect(readFileSync("src/server/order/place.ts", "utf8")).not.toMatch(/identifyCustomer\([^;]*\)\)!/);
    const action = readFileSync("src/app/admin/(app)/m/[merchant]/crm/promo-actions.ts", "utf8");
    expect(action).toMatch(/result = \{ campaignId: created\.campaignId, audience: counted\.audience, tests: counted\.tests \};/);
    expect(promoSendNowLabel(3, 2)).toBe("Kirim sekarang ke 3 orang");
    expect(promoSendNowLabel(0, 0)).toBe("Kirim sekarang ke 0 orang");
  });
});

describe.skipIf(!testDatabaseUrl)("test customers against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let shop: Menu;
  let other: Menu;
  const OWNER_EMAIL = "pemilik@kedai-uji.test";
  const LISTED_PHONE = "081299990001";
  const LISTED_E164 = "+6281299990001";
  const list = (): TestList => ({ phones: new Set([LISTED_E164]), emails: new Set([OWNER_EMAIL]) });
  let listed: string;
  let unlisted: string;

  const real = async (menu: Menu, n: number, minutes = 0) => {
    const r = await applyOrderSnapshot(
      crm,
      orderSnapshot(menu, { phone: `08129000${String(n).padStart(4, "0")}`, email: `tamu${n}@contoh.test`, name: `Tamu ${n}`, lines: [{ dish: "Kopi Susu" }], at: at(minutes) }),
      at(minutes),
      { rewardOnSale: ALWAYS_ON_SALE },
    );
    await recordConsent(crm, menu.merchantId, r.customerId!, "whatsapp", true, "checkout", null, at(minutes));
    await allWroteFirst(crm, at(minutes));
    await recordConsent(crm, menu.merchantId, r.customerId!, "email", true, "checkout", null, at(minutes));
    // Confirmed, as through Poin saya: a guest's email promo needs it (ADR-082).
    await crm.updateTable("crm_identities").set({ verified_at: at(minutes) }).where("customer_id", "=", r.customerId!).where("kind", "=", "email").execute();
    return r.customerId!;
  };

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    shop = await seedMerchant(db, "kedai-uji");
    other = await seedMerchant(db, "kedai-lain");
    for (let i = 1; i <= 3; i++) await real(shop, i);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("checks the form at the boundary and refuses an address a customer here already has", async () => {
    const add = (over: Partial<Parameters<typeof addTestCustomer>[2]>) =>
      addTestCustomer(crm, shop.merchantId, { name: "Uji QA", phone: "", email: "", whatsappConsent: false, emailConsent: false, ...over }, null, at(1));
    await expect(add({ phone: "12" })).rejects.toThrow(/Nomor HP tidak valid/);
    await expect(add({ email: "bukan-email" })).rejects.toThrow(/email tidak valid/);
    await expect(add({})).rejects.toThrow(/Isi nomor HP atau email/);
    await expect(add({ name: " ", phone: LISTED_PHONE })).rejects.toThrow(/Nama wajib/);
    await expect(add({ phone: LISTED_PHONE, emailConsent: true })).rejects.toThrow(/butuh alamat email/);
    await expect(add({ email: OWNER_EMAIL, whatsappConsent: true })).rejects.toThrow(/butuh nomor HP/);
    // A real guest's number or email never becomes a test customer's.
    await expect(add({ phone: "0812 9000 0001" })).rejects.toThrow(/Nomor HP ini sudah dipakai/);
    await expect(add({ email: "TAMU2@contoh.test" })).rejects.toThrow(/Email ini sudah dipakai/);
    expect(await listTestCustomers(crm, shop.merchantId)).toEqual([]);

    listed = await add({ name: "Uji QA", phone: LISTED_PHONE, email: OWNER_EMAIL, whatsappConsent: true, emailConsent: true });
    unlisted = await add({ name: "Uji Lain", phone: "081299990002", email: "qa-lain@contoh.test", whatsappConsent: true, emailConsent: true });
    const consents = await crm.selectFrom("crm_consents").select(["channel", "granted", "source"]).where("customer_id", "=", listed).orderBy("channel").execute();
    expect(consents).toEqual([
      { channel: "email", granted: true, source: "studio" },
      { channel: "whatsapp", granted: true, source: "studio" },
    ]);
    expect((await listTestCustomers(crm, shop.merchantId)).map((c) => [c.name, c.phone, c.email]).sort()).toEqual([
      ["Uji Lain", "+6281299990002", "qa-lain@contoh.test"],
      ["Uji QA", LISTED_E164, OWNER_EMAIL],
    ]);
    // The row says which promo channels the owner ticked (PM CRM, 29 Oct).
    expect((await listTestCustomers(crm, shop.merchantId)).find((c) => c.id === listed)).toMatchObject({ whatsappConsent: true, emailConsent: true });
    // Another merchant's numbers are its own: the same number is free there, and its list is empty.
    await addTestCustomer(crm, other.merchantId, { name: "Uji", phone: LISTED_PHONE, email: "", whatsappConsent: false, emailConsent: false }, null, at(1));
    expect(await listTestCustomers(crm, other.merchantId)).toHaveLength(1);
    expect((await listTestCustomers(crm, shop.merchantId)).every((c) => c.name?.startsWith("Uji"))).toBe(true);
  });

  it("keeps the marker for good, either way", async () => {
    await expect(crm.updateTable("crm_customers").set({ is_test: false }).where("id", "=", listed).execute()).rejects.toThrow(/cannot change/);
    const someone = (await listCustomers(crm, shop.merchantId)).items[0].id;
    await expect(crm.updateTable("crm_customers").set({ is_test: true }).where("id", "=", someone).execute()).rejects.toThrow(/cannot change/);
  });

  it("never merges a test customer with a real one", async () => {
    const r = await identifyCustomer(crm, shop.merchantId, { phone: "0812 9000 0001", email: OWNER_EMAIL }, at(2));
    expect(r!.mergedIds).toEqual([]);
    const ids = await crm.selectFrom("crm_customers").select(["id", "status"]).where("id", "in", [listed, r!.customerId]).execute();
    expect(ids.every((row) => row.status === "active")).toBe(true);
    // The number decides: the guest is the real customer, and the email stays with the test customer.
    expect(r!.customerId).not.toBe(listed);
    const email = await crm.selectFrom("crm_identities").select("customer_id").where("merchant_id", "=", shop.merchantId).where("value", "=", OWNER_EMAIL).executeTakeFirstOrThrow();
    expect(email.customer_id).toBe(listed);
  });

  describe("figures, lists and exports", () => {
    // A sale held by the test customer, with its points: figures must leave a test customer's orders
    // and points out however they got there. Checkout never links one (see "checkout" below), so it is
    // linked by hand here and the order applied again, which earns on the linked profile.
    beforeAll(async () => {
      const snapshot = orderSnapshot(shop, { phone: LISTED_PHONE, lines: [{ dish: "Croissant" }], at: at(3) });
      const first = await applyOrderSnapshot(crm, snapshot, at(3), { rewardOnSale: ALWAYS_ON_SALE });
      expect(first.customerId).toBeNull();
      await crm.updateTable("crm_orders").set({ customer_id: listed }).where("id", "=", first.crmOrderId!).execute();
      await applyOrderSnapshot(crm, snapshot, at(3), { rewardOnSale: ALWAYS_ON_SALE });
    });

    it("Daftar pelanggan and its count leave them out", async () => {
      const list = await listCustomers(crm, shop.merchantId, { pageSize: 100 });
      expect(list.total).toBe(3);
      expect(list.items.map((c) => c.name).sort()).toEqual(["Tamu 1", "Tamu 2", "Tamu 3"]);
      expect((await listCustomers(crm, shop.merchantId, { search: "Uji" })).total).toBe(0);
    });

    it("the member report, its export, the points summary and the ledger export leave them out", async () => {
      const filters = parseMemberFilters({});
      const report = await listMemberReport(crm, shop.merchantId, filters, { scope: null });
      expect(report.total).toBe(3);
      const csv = await memberReportCsv(crm, shop.merchantId, filters, { scope: null, fullContact: true, storeName: () => "" });
      expect(csv.rows).toBe(3);
      expect(csv.csv).not.toContain(LISTED_E164);
      expect(csv.csv).not.toContain(OWNER_EMAIL);
      const points = { from: "2026-10-01", to: "2026-10-31" };
      const ledger = await listPointLedger(crm, shop.merchantId, points, { scope: null, pageSize: 100 });
      expect(ledger.items.some((row) => row.phone === LISTED_E164)).toBe(false);
      const ledgerCsv = await pointLedgerCsv(crm, shop.merchantId, points, { scope: null, fullContact: true, storeName: () => "" });
      expect(ledgerCsv.csv).not.toContain(LISTED_E164);
      const summary = await pointsSummary(crm, shop.merchantId, points, null, at(4));
      const tester = await crm.selectFrom("crm_customers").select("points_balance").where("id", "=", listed).executeTakeFirstOrThrow();
      expect(Number(tester.points_balance)).toBeGreaterThan(0);
      const realBalances = await crm.selectFrom("crm_customers").select("points_balance").where("merchant_id", "=", shop.merchantId).where("is_test", "=", false).execute();
      expect(summary.outstanding).toBe(realBalances.reduce((s, r) => s + Number(r.points_balance), 0));
      expect(summary.earned).toBe(summary.outstanding);
    });

    it("Ringkasan and the month numbers count them as nobody, their order as a guest's without a number", async () => {
      const overview = await crmOverview(crm, shop.merchantId, at(-60), at(60));
      // Three real members, each with one order; the test customers' order is one of four sales.
      expect(overview.members).toBe(3);
      expect(overview.newMembers).toBe(3);
      expect(overview.activeMembers).toBe(3);
      expect(overview.memberRevenue).toBe(3 * shop.dishes["Kopi Susu"].price);
      expect(overview.identification.reduce((s, r) => s + r.identified, 0)).toBe(3);
      expect(overview.identification.reduce((s, r) => s + r.orders, 0)).toBe(4);
      expect(overview.points.earned).toBe(overview.points.outstanding);
      expect(overview.tiers.reduce((s, t) => s + t.members, 0)).toBeLessThanOrEqual(3);
      expect(overview.daily.reduce((s, d) => s + d.newMembers, 0)).toBe(3);
      expect(overview.daily.reduce((s, d) => s + d.memberOrders, 0)).toBe(3);
      const month = await monthNumbers(crm, shop.merchantId, at(60));
      expect(month.current.newMembers).toBe(3);
      expect(month.current.buyers).toBe(3);
      expect(month.current.memberRevenue).toBe(3 * shop.dishes["Kopi Susu"].price);
    });

    it("segments: the count, the sample and the snapshot a campaign sends to leave them out", async () => {
      expect(await countSegment(crm, shop.merchantId, {}, at(5))).toBe(3);
      const sample = await sampleSegment(crm, shop.merchantId, {}, at(5), 50);
      expect(sample.map((s) => s.id)).not.toContain(listed);
      const segmentId = await saveSegment(crm, shop.merchantId, null, { name: "Semua", description: null, rules: {} }, at(5));
      expect(await refreshSegment(crm, shop.merchantId, segmentId, at(5))).toBe(3);
      const members = await crm.selectFrom("crm_segment_members").select("customer_id").where("segment_id", "=", segmentId).execute();
      expect(members.map((m) => m.customer_id)).not.toContain(listed);
      expect(members.map((m) => m.customer_id)).not.toContain(unlisted);
      // "Belum setuju promo" names real people only: the other merchant's test customer, with a number
      // and no consent, is nobody there.
      expect(await withoutPromoConsent(crm, other.merchantId, {}, at(5))).toBe(0);
    });

    it("a voucher programme's numbers leave their vouchers out", async () => {
      const programId = await saveVoucherProgram(crm, shop.merchantId, null, {
        name: "Uji voucher", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 0, freeDishId: null, storeIds: null, channels: null,
        sharedCode: null, validDays: 7, startsAt: null, endsAt: null, usageLimit: null, perCustomerLimit: 1, pointsCost: null, minTierRank: 0, isActive: true,
      });
      const issued = async () => (await listVoucherPrograms(crm, shop.merchantId)).find((p) => p.id === programId)!.issued;
      const someone = (await listCustomers(crm, shop.merchantId)).items[0].id;
      await inTransaction(crm, (trx) => issueVoucher(trx, { merchantId: shop.merchantId, programId, customerId: someone, reason: "manual", now: at(6) }));
      await inTransaction(crm, (trx) => issueVoucher(trx, { merchantId: shop.merchantId, programId, customerId: listed, reason: "manual", now: at(6) }));
      expect(await issued()).toBe(1);
    });
  });

  describe("promos and delivery", () => {
    let emailPromo: string;

    beforeAll(async () => {
      emailPromo = await saveTemplate(crm, shop.merchantId, null, { name: "Kabar", channel: "email", purpose: "marketing", subject: "Kabar {{nama}}", body: "Halo {{nama}}", providerTemplateName: null });
    });

    it("a promo's reach counts guests; the test copies it will queue are counted apart, and a send to them alone is not refused", async () => {
      const options = { purpose: "marketing" as const, channel: "email" as const, capDays: 0, holdoutPercent: 50, seed: "s" };
      // Three real customers with email consent, and two test customers: under 20, so nobody held back.
      expect(await promoAudience(crm, shop.merchantId, {}, at(7), options)).toEqual({ audience: 3, heldOut: 0, tests: 2 });
      // A group with no guest in it, only the owner's test customers: QA's own test goes.
      const reach = { channel: "email" as const, purpose: "marketing" as const, holdoutPercent: 0, seed: "s", sourceCampaignId: null, voucherDays: null, sendAt: at(7), now: at(7), whatsApp: null };
      expect(await reachRefusal(crm, shop.merchantId, { ...reach, rules: { boughtDishIds: [shop.dishes["Croissant"].id] } })).toBeNull();
      expect(await reachRefusal(crm, other.merchantId, { ...reach, rules: { boughtDishIds: [shop.dishes["Croissant"].id] } })).not.toBeNull();
      // And the send queues the test copy although the group's snapshot is empty.
      const segmentId = await saveSegment(crm, shop.merchantId, null, { name: "Croissant", description: null, rules: { boughtDishIds: [shop.dishes["Croissant"].id] } }, at(7));
      const campaignId = await saveCampaign(crm, shop.merchantId, null, { name: "Hanya uji", segmentId, templateId: emailPromo, voucherProgramId: null, holdoutPercent: 0, attributionDays: 7 });
      await scheduleCampaign(crm, shop.merchantId, campaignId, at(7), at(7), null);
      await runDueCampaigns(crm, at(7));
      const rows = await crm.selectFrom("crm_messages").select(["customer_id", "status"]).where("campaign_id", "=", campaignId).execute();
      expect(rows).toEqual([{ customer_id: listed, status: "queued" }]);
      await crm.updateTable("crm_messages").set({ status: "suppressed", suppressed_reason: "cancelled" }).where("campaign_id", "=", campaignId).execute();
    });

    it("a test customer alone never raises a daily suggestion", async () => {
      const lone = await seedMerchant(db, "kedai-sepi");
      const id = await addTestCustomer(crm, lone.merchantId, { name: "Uji", phone: "081299990009", email: "", whatsappConsent: true, emailConsent: false }, null, at(7));
      // Born today: the birthday suggestion would count them.
      await updateProfile(crm, lone.merchantId, id, { name: "Uji", birthDate: "1990-10-20" });
      await refreshSuggestions(crm, lone.merchantId, at(8));
      expect(await listSuggestions(crm, lone.merchantId, at(8))).toEqual([]);
    });

    it("a campaign queues the matching test customers, never in its group's snapshot, and its result leaves them out", async () => {
      const segmentId = await saveSegment(crm, shop.merchantId, null, { name: "Semua email", description: null, rules: {} }, at(8));
      const campaignId = await saveCampaign(crm, shop.merchantId, null, { name: "Email uji", segmentId, templateId: emailPromo, voucherProgramId: null, holdoutPercent: 0, attributionDays: 7 });
      await scheduleCampaign(crm, shop.merchantId, campaignId, at(9), at(9), null);
      await runDueCampaigns(crm, at(10));
      const rows = await crm.selectFrom("crm_messages").select(["customer_id", "status", "to_address"]).where("campaign_id", "=", campaignId).execute();
      const byCustomer = new Map(rows.map((r) => [r.customer_id, r]));
      expect(byCustomer.get(listed)?.status).toBe("queued");
      expect(byCustomer.get(unlisted)?.status).toBe("queued");
      const members = await crm.selectFrom("crm_segment_members").select("customer_id").where("segment_id", "=", segmentId).execute();
      expect(members.map((m) => m.customer_id)).not.toContain(listed);

      // The same text a guest gets, no "[uji]" label.
      const bodies = await crm.selectFrom("crm_messages").select(["customer_id", "body", "subject"]).where("campaign_id", "=", campaignId).execute();
      expect(bodies.find((r) => r.customer_id === listed)).toMatchObject({ body: "Halo Uji", subject: "Kabar Uji" });
      expect(bodies.filter((r) => r.customer_id !== listed && r.customer_id !== unlisted).every((r) => r.body === "Halo Tamu")).toBe(true);

      // Queued with the first batch and due just ahead of it: the first two taken are the test copies,
      // so QA sees the promo before the guests' queue runs (PM CRM on #640, point 2). The listed address
      // goes, the other test customer's is held.
      const testList = async (merchantId: string) => (merchantId === shop.merchantId ? list() : { phones: new Set<string>(), emails: new Set<string>() });
      const sender = new Capture();
      await dispatchDueMessages(crm, sender, at(11), 2, { env, testList });
      expect(sender.sent.map((m) => m.to)).toEqual([OWNER_EMAIL]);
      // The test copies went first; the guests' messages still wait, so "Batalkan" still works for them
      // and nothing a test customer took is counted as claimed (Hermes on #640).
      expect(await promoSendState(crm, shop.merchantId, campaignId)).toMatchObject({ undoable: true, claimed: 0, recipients: 3 });
      await dispatchDueMessages(crm, sender, at(11), 100, { env, testList });
      const after = await crm.selectFrom("crm_messages").select(["customer_id", "status", "suppressed_reason"]).where("campaign_id", "=", campaignId).execute();
      const state = new Map(after.map((r) => [r.customer_id, [r.status, r.suppressed_reason]]));
      expect(state.get(listed)).toEqual(["sent", null]);
      expect(state.get(unlisted)).toEqual(["suppressed", "test_customer"]);
      expect(sender.sent.map((m) => m.to)).not.toContain("qa-lain@contoh.test");
      expect(after.filter((r) => r.status === "sent")).toHaveLength(4);

      // "Terkirim" and the toast count guests; the test copy is said apart (point 1).
      const [summary] = await listCampaigns(crm, shop.merchantId, campaignId);
      expect(summary.counts).toMatchObject({ sent: 3, suppressed: 0, queued: 0 });
      expect(summary.testAddressesSent).toBe(1);
      expect((await promoSendState(crm, shop.merchantId, campaignId))!.recipients).toBe(3);
      const report = await campaignReport(crm, shop.merchantId, campaignId);
      expect(report!.treated.customers).toBe(3);

      // The weekly promo cap is the guests': a second promo the same week is capped for them, while the
      // test customers get it again, and the capped count names guests only.
      const again = await saveCampaign(crm, shop.merchantId, null, { name: "Email uji 2", segmentId, templateId: emailPromo, voucherProgramId: null, holdoutPercent: 0, attributionDays: 7 });
      await scheduleCampaign(crm, shop.merchantId, again, at(20), at(20), null);
      await runDueCampaigns(crm, at(21));
      const second = await crm.selectFrom("crm_messages").select(["customer_id", "status", "suppressed_reason"]).where("campaign_id", "=", again).execute();
      expect(second.filter((r) => r.customer_id === listed || r.customer_id === unlisted).map((r) => r.status)).toEqual(["queued", "queued"]);
      expect(second.filter((r) => r.suppressed_reason === "promo_cap")).toHaveLength(3);
      const [capped] = await listCampaigns(crm, shop.merchantId, again);
      expect(capped.counts).toMatchObject({ capped: 3, queued: 0, suppressed: 0 });
      await crm.updateTable("crm_messages").set({ status: "suppressed", suppressed_reason: "cancelled" }).where("campaign_id", "=", again).where("status", "=", "queued").execute();
    });

    it("a test copy held for an address off the list takes its voucher back with it", async () => {
      const programId = await saveVoucherProgram(crm, shop.merchantId, null, {
        name: "Uji hadiah", discountType: "amount", value: 5_000, maxDiscount: null, minSpend: 0, freeDishId: null, storeIds: null, channels: null,
        sharedCode: null, validDays: 7, startsAt: null, endsAt: null, usageLimit: null, perCustomerLimit: 5, pointsCost: null, minTierRank: 0, isActive: true,
      });
      const template = (await getTemplate(crm, shop.merchantId, emailPromo))!;
      await inTransaction(crm, (trx) =>
        enqueueMessage(trx, { merchantId: shop.merchantId, customerId: unlisted, template, dedupeKey: "uji-voucher", now: at(25), voucherProgramId: programId, voucherReason: "campaign", skipPromoCap: true }),
      );
      const row = await crm.selectFrom("crm_messages").select(["voucher_id"]).where("dedupe_key", "=", "uji-voucher").executeTakeFirstOrThrow();
      expect(row.voucher_id).not.toBeNull();
      await dispatchDueMessages(crm, new Capture(), at(25), 100, { env, testList: async () => list() });
      expect(await crm.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("dedupe_key", "=", "uji-voucher").executeTakeFirstOrThrow()).toEqual({ status: "suppressed", suppressed_reason: "test_customer" });
      expect((await crm.selectFrom("crm_vouchers").select("status").where("id", "=", row.voucher_id!).executeTakeFirstOrThrow()).status).toBe("void");
    });

    it("a WhatsApp test copy keeps the number's hours, its daily limit and its pacing; a held one gives its slot back", async () => {
      const waPromo = await saveTemplate(crm, shop.merchantId, null, { name: "Kabar WA", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}", providerTemplateName: null });
      await allWroteFirst(crm, at(30));
      // Only the listed test customer agrees to WhatsApp promos now, so the turn order is known.
      await recordConsent(crm, shop.merchantId, unlisted, "whatsapp", false, "studio", null, at(30));
      const segmentId = await saveSegment(crm, shop.merchantId, null, { name: "Semua WA", description: null, rules: {} }, at(30));
      const campaignId = await saveCampaign(crm, shop.merchantId, null, { name: "WA uji", segmentId, templateId: waPromo, voucherProgramId: null, holdoutPercent: 0, attributionDays: 7 });
      await scheduleCampaign(crm, shop.merchantId, campaignId, at(30), at(30), null);
      // 21.30 WIB the same day: outside 09.00-20.00.
      const night = new Date("2026-10-20T14:30:00Z");
      await runDueCampaigns(crm, night);
      const copy = await crm.selectFrom("crm_messages").select(["id", "status"]).where("campaign_id", "=", campaignId).where("customer_id", "=", listed).executeTakeFirstOrThrow();
      expect(copy.status).toBe("queued");
      const senderKey = `uji-${campaignId}`;
      const guard = { config: waGuardConfig({ WA_PROMO_DAILY_LIMIT: "1" }), senderKey, random: () => 0.5 };
      const sender = new Capture();
      const send = (when: Date) => dispatchDueMessages(crm, sender, when, 100, { env, testList: async () => list(), whatsAppGuard: guard });
      await send(night);
      expect(sender.sent).toEqual([]);
      // 10.00 WIB the next day: it goes, and it takes the day's only slot and starts the gap.
      const morning = new Date("2026-10-21T03:00:00Z");
      await send(morning);
      expect(sender.sent.map((m) => m.to)).toEqual([LISTED_E164]);
      const state = await crm.selectFrom("crm_whatsapp_senders").select(["promo_count", "next_promo_at"]).where("sender_key", "=", senderKey).executeTakeFirstOrThrow();
      expect(state.promo_count).toBe(1);
      expect(state.next_promo_at!.getTime()).toBeGreaterThan(morning.getTime());
      // A guest's promo queued after it waits for tomorrow: the test copy spent today's limit.
      const guest = (await listCustomers(crm, shop.merchantId)).items[0].id;
      const template = (await getTemplate(crm, shop.merchantId, waPromo))!;
      await inTransaction(crm, (trx) => enqueueMessage(trx, { merchantId: shop.merchantId, customerId: guest, template, dedupeKey: "wa-tamu", now: morning, skipPromoCap: true }));
      await send(new Date(morning.getTime() + 10 * 60_000));
      expect(sender.sent).toHaveLength(1);
      expect((await crm.selectFrom("crm_messages").select("status").where("dedupe_key", "=", "wa-tamu").executeTakeFirstOrThrow()).status).toBe("queued");

      // The next day a test copy to an address off the list takes the turn first, is held, and gives
      // the day's only slot back, so the guest's promo still goes that day.
      const nextDay = new Date("2026-10-22T03:00:00Z");
      await recordConsent(crm, shop.merchantId, unlisted, "whatsapp", true, "studio", null, nextDay);
      await allWroteFirst(crm, nextDay);
      await inTransaction(crm, (trx) =>
        enqueueMessage(trx, { merchantId: shop.merchantId, customerId: unlisted, template, dedupeKey: "wa-uji-lain", now: nextDay, sendAfter: new Date(morning.getTime() - 1), skipPromoCap: true }),
      );
      await send(nextDay);
      expect((await crm.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("dedupe_key", "=", "wa-uji-lain").executeTakeFirstOrThrow()).suppressed_reason).toBe("test_customer");
      expect((await crm.selectFrom("crm_whatsapp_senders").select("promo_count").where("sender_key", "=", senderKey).executeTakeFirstOrThrow()).promo_count).toBe(0);
      await send(new Date(nextDay.getTime() + 60_000));
      expect((await crm.selectFrom("crm_messages").select("status").where("dedupe_key", "=", "wa-tamu").executeTakeFirstOrThrow()).status).toBe("sent");
      expect(sender.sent.map((m) => m.to)).not.toContain("+6281299990002");
    });

    it("an account message (a struk, an automation) to a test customer goes only to a listed address, read at send", async () => {
      const receipt = await saveTemplate(crm, shop.merchantId, null, { name: "Struk", channel: "whatsapp", purpose: "transactional", subject: null, body: "Struk {{nama}}", providerTemplateName: null });
      const template = (await getTemplate(crm, shop.merchantId, receipt))!;
      const queue = (customerId: string, key: string) => inTransaction(crm, (trx) => enqueueMessage(trx, { merchantId: shop.merchantId, customerId, template, dedupeKey: key, now: at(12) }));
      const someone = (await listCustomers(crm, shop.merchantId)).items[0].id;
      await queue(listed, "struk-1");
      await queue(unlisted, "struk-2");
      await queue(someone, "struk-3");
      // No list at all (a caller that forgot it): no test customer is written to; a guest still is.
      await dispatchDueMessages(crm, new Capture(), at(13), 100, {});
      const status = async (key: string) => (await crm.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("dedupe_key", "=", key).executeTakeFirstOrThrow());
      expect(await status("struk-1")).toEqual({ status: "suppressed", suppressed_reason: "test_customer" });
      expect(await status("struk-2")).toEqual({ status: "suppressed", suppressed_reason: "test_customer" });
      expect(await status("struk-3")).toEqual({ status: "sent", suppressed_reason: null });
      // With the list, the listed number goes.
      await queue(listed, "struk-4");
      await dispatchDueMessages(crm, new Capture(), at(14), 100, { testList: async () => list() });
      expect(await status("struk-4")).toEqual({ status: "sent", suppressed_reason: null });
      // The owner took the number off the list after it was queued: it is held at send.
      await queue(listed, "struk-5");
      await dispatchDueMessages(crm, new Capture(), at(15), 100, { testList: async () => ({ phones: new Set(), emails: new Set([OWNER_EMAIL]) }) });
      expect(await status("struk-5")).toEqual({ status: "suppressed", suppressed_reason: "test_customer" });
    });
  });

  it("checkout: a guest who types a test customer's number or email keeps the sale, and the test profile is left alone", async () => {
    const before = await crm.selectFrom("crm_identities").select(["kind", "value", "customer_id"]).where("customer_id", "=", listed).orderBy("kind").execute();
    const balance = async () => Number((await crm.selectFrom("crm_customers").select("points_balance").where("id", "=", listed).executeTakeFirstOrThrow()).points_balance);
    const points = await balance();
    // The test customer's number and a new email: the sale stays unidentified.
    const byNumber = await applyOrderSnapshot(crm, orderSnapshot(shop, { phone: LISTED_PHONE, email: "baru@contoh.test", lines: [{ dish: "Kopi Susu" }], at: at(40) }), at(40), { rewardOnSale: ALWAYS_ON_SALE });
    expect(byNumber.customerId).toBeNull();
    // A real number and the test customer's email: the sale is the real guest's.
    const guest = (await listCustomers(crm, shop.merchantId, { search: "Tamu 1" })).items[0].id;
    const byEmail = await applyOrderSnapshot(crm, orderSnapshot(shop, { phone: "0812 9000 0001", email: OWNER_EMAIL, lines: [{ dish: "Kopi Susu" }], at: at(41) }), at(41), { rewardOnSale: ALWAYS_ON_SALE });
    expect(byEmail.customerId).toBe(guest);
    expect(await crm.selectFrom("crm_identities").select(["kind", "value", "customer_id"]).where("customer_id", "=", listed).orderBy("kind").execute()).toEqual(before);
    expect(await balance()).toBe(points);
  });

  it("the bridge reads the list Servana already keeps: active summary numbers and active Owner emails", async () => {
    const role = async (merchantId: string, name: string, system: boolean) =>
      (await db.insertInto("roles").values({ merchant_id: merchantId, name, is_system: system }).returning("id").executeTakeFirstOrThrow()).id;
    const owner = await role(shop.merchantId, "Owner", true);
    const cashier = await role(shop.merchantId, "Kasir", false);
    const otherOwner = await role(other.merchantId, "Owner", true);
    const member = async (merchantId: string, email: string, roleId: string, extra: { status?: string; is_platform_support?: boolean } = {}) => {
      const user = await db.insertInto("users").values({ email, full_name: email }).returning("id").executeTakeFirstOrThrow();
      return (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: merchantId, role_id: roleId, status: "active", ...extra }).returning("id").executeTakeFirstOrThrow()).id;
    };
    const ownerMember = await member(shop.merchantId, OWNER_EMAIL, owner);
    await member(shop.merchantId, "kasir@kedai-uji.test", cashier);
    // Another system role (platform support has one) is not the Owner.
    await member(shop.merchantId, "sistem@kedai-uji.test", await role(shop.merchantId, "Dukungan", true));
    await member(shop.merchantId, "dukungan@servana.test", owner, { is_platform_support: true });
    await member(shop.merchantId, "mantan@kedai-uji.test", owner, { status: "disabled" });
    await member(other.merchantId, "pemilik@kedai-lain.test", otherOwner);
    await db
      .insertInto("owner_summary_recipients")
      .values([
        { merchant_id: shop.merchantId, membership_id: ownerMember, name: "Pemilik", phone: LISTED_E164, status: "active" },
        { merchant_id: shop.merchantId, name: "Belum jawab", phone: "+6281299990003", status: "pending" },
        { merchant_id: shop.merchantId, name: "Dihapus", phone: "+6281299990004", status: "active", removed_at: at(0) },
        { merchant_id: other.merchantId, name: "Lain", phone: "+6281299990005", status: "active" },
      ])
      .execute();
    const found = await loadTestList(db, shop.merchantId);
    expect([...found.phones]).toEqual([LISTED_E164]);
    expect([...found.emails]).toEqual([OWNER_EMAIL]);
  });
});
