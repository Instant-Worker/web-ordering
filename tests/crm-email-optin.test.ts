import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { EmailSender, TestList } from "@/server/crm/contracts";
import { eraseCustomer, identifyCustomer, recordConsent } from "@/server/crm/customers";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import {
  confirmEmailOptIn,
  EMAIL_OPTIN_ADDRESS_PER_HOUR,
  emailOptInLink,
  emailOptInStatus,
  emailStatusKind,
  purgeEmailOptIns,
  requestEmailOptIn,
  stopEmailPromo,
  type OptInMail,
} from "@/server/crm/email-optin";
import { suppressAddress } from "@/server/crm/email-suppression";
import { enqueueMessage, getTemplate, saveTemplate, type MessageSender, type OutgoingMessage } from "@/server/crm/messaging";
import { addTestCustomer } from "@/server/crm/test-customers";
import { EMAIL_CONFIRM_HOURS, EMAIL_PROMO_TEXT_VERSION } from "@/lib/crm/email-optin-text";
import { freshDatabase, seedMerchant, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * Optional email in Poin saya with double opt-in (#630 part a, ADR-080), against PostgreSQL: the token
 * (hashed, once, expiring, replaced by a newer one), idempotent requests, the promo consent apart from
 * WhatsApp, suppression left alone, the per-address limit, the answer that never tells whose address it
 * is, and test customers written to only on the owner's test list.
 */

const T0 = new Date("2026-10-28T03:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const BASE = "https://studio.servana.example";

class Capture implements MessageSender {
  readonly channels = ["email"] as const;
  readonly sent: OutgoingMessage[] = [];
  failNext = false;
  async send(message: OutgoingMessage) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("provider down");
    }
    this.sent.push(message);
    return { providerMessageId: `cap-${this.sent.length}` };
  }
}

describe("Studio cannot give email promo consent (source guard, ADR-080)", () => {
  it("refuses a granted email consent in the action and offers only the stop on the page", () => {
    const actions = readFileSync("src/app/admin/(app)/m/[merchant]/crm/actions.ts", "utf8");
    const action = actions.slice(actions.indexOf("export async function setConsentAction"));
    const body = action.slice(0, action.indexOf("\n}\n"));
    expect(body).toMatch(/if \(channel === "email" && granted\) throw new InputError\(/);
    const page = readFileSync("src/app/admin/(app)/m/[merchant]/crm/customers/[customerId]/page.tsx", "utf8");
    const email = page.slice(page.indexOf('if (channel === "email") {'), page.indexOf("Mau terima promo lewat {channel"));
    expect(email).toMatch(/name="granted" value="false"/);
    expect(email).not.toMatch(/Catat mau terima promo/);
  });
});

const tokenOf = (message: OutgoingMessage) => /\/admin\/email\/konfirmasi\/(seo_[A-Za-z0-9_-]{43})/.exec(message.body)![1];

describe.skipIf(!testDatabaseUrl)("email double opt-in against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let merchantId: string;
  let otherMerchantId: string;
  let phoneSeq = 0;
  const sender = new Capture();
  let list: TestList = { phones: new Set(), emails: new Set(["owner@kedai.test"]) };
  const emailSender: EmailSender = { names: { fallback: "Kedai Uji", byStore: {} }, stores: {}, firstStoreId: null, brand: null };
  const mail = (): OptInMail => ({ sender, baseUrl: BASE, emailSender, testList: async () => list });

  async function guest(merchant = merchantId): Promise<string> {
    const phone = `+62812700${String(++phoneSeq).padStart(5, "0")}`;
    return (await identifyCustomer(crm, merchant, { phone, name: "Rani Putri" }, at(0)))!.customerId;
  }
  const request = (customerId: string, address: string, wantsPromo: boolean, now = at(1), merchant = merchantId) =>
    requestEmailOptIn(crm, { merchantId: merchant, customerId, address, wantsPromo, now }, mail());
  const consents = (customerId: string, channel: "email" | "whatsapp") =>
    crm.selectFrom("crm_consents").select(["granted", "source", "recorded_at"]).where("customer_id", "=", customerId).where("channel", "=", channel).orderBy("id").execute();
  const emails = (customerId: string) => crm.selectFrom("crm_identities").select(["value", "verified_at"]).where("customer_id", "=", customerId).where("kind", "=", "email").execute();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    merchantId = (await seedMerchant(db, "kedai-optin")).merchantId;
    otherMerchantId = (await seedMerchant(db, "kedai-lain")).merchantId;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("sends one confirmation email and attaches nothing until the link's button is pressed", async () => {
    const customerId = await guest();
    await recordConsent(crm, merchantId, customerId, "whatsapp", true, "checkout", null, at(0));
    const before = sender.sent.length;
    const result = await request(customerId, "rani@contoh.id", true);
    expect(result.repeat).toBe(false);
    expect(result.expiresAt).toEqual(new Date(at(1).getTime() + EMAIL_CONFIRM_HOURS * 3_600_000));
    expect(sender.sent).toHaveLength(before + 1);
    const message = sender.sent.at(-1)!;
    expect(message).toMatchObject({ channel: "email", to: "rani@contoh.id", purpose: "transactional" });
    expect(message.subject).toBe("Konfirmasi email kamu untuk Kedai Uji");
    expect(message.email?.html).toContain("Konfirmasi email");
    expect(message.email?.headers).toEqual({});
    const token = tokenOf(message);

    // Only the hash is stored; the row records the choice, the text version and the source.
    const row = await crm.selectFrom("crm_email_optins").selectAll().where("customer_id", "=", customerId).executeTakeFirstOrThrow();
    expect(row.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row).toMatchObject({ address: "rani@contoh.id", wants_promo: true, text_version: EMAIL_PROMO_TEXT_VERSION, source: "poin_saya", skipped_reason: null });
    expect(row.sent_at).not.toBeNull();

    // No email identity and no email consent before the button, and opening the page changes nothing.
    expect(await emails(customerId)).toEqual([]);
    expect(await consents(customerId, "email")).toEqual([]);
    expect(emailStatusKind(await emailOptInStatus(crm, merchantId, customerId, at(2)))).toBe("pending");
    expect(await emailOptInLink(crm, token, at(2))).toMatchObject({ state: "ready", merchantId, wantsPromo: true });
    expect(await emails(customerId)).toEqual([]);

    expect(await confirmEmailOptIn(crm, token, at(3))).toMatchObject({ state: "confirmed", wantsPromo: true, blocked: null });
    expect(await emails(customerId)).toEqual([{ value: "rani@contoh.id", verified_at: at(3) }]);
    expect(await consents(customerId, "email")).toEqual([{ granted: true, source: "email_confirm", recorded_at: at(3) }]);
    // WhatsApp consent is its own: untouched.
    expect(await consents(customerId, "whatsapp")).toEqual([{ granted: true, source: "checkout", recorded_at: at(0) }]);
    expect(emailStatusKind(await emailOptInStatus(crm, merchantId, customerId, at(4)))).toBe("active");
  });

  it("only a confirmed address gets an email promo; without the press the promo is not queued", async () => {
    const templateId = await saveTemplate(crm, merchantId, null, { name: "Kabar", channel: "email", purpose: "marketing", subject: "Kabar {{nama}}", body: "Halo {{nama}}", providerTemplateName: null });
    const template = (await getTemplate(crm, merchantId, templateId))!;
    const waiting = await guest();
    await request(waiting, "waiting@contoh.id", true);
    const confirmed = await guest();
    await request(confirmed, "confirmed@contoh.id", true);
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(2));
    const queue = (customerId: string, key: string) => inTransaction(crm, (trx) => enqueueMessage(trx, { merchantId, customerId, template, dedupeKey: key, now: at(5), skipPromoCap: true }));
    expect(await queue(waiting, "promo-waiting")).not.toBe("queued");
    expect(await queue(confirmed, "promo-confirmed")).toBe("queued");
    const row = await crm.selectFrom("crm_messages").select("to_address").where("dedupe_key", "=", "promo-confirmed").executeTakeFirstOrThrow();
    expect(row.to_address).toBe("confirmed@contoh.id");
  });

  it("a link works once: pressing again, or after a stop, never gives the consent back", async () => {
    const customerId = await guest();
    await request(customerId, "sekali@contoh.id", true);
    const token = tokenOf(sender.sent.at(-1)!);
    await confirmEmailOptIn(crm, token, at(2));
    expect(await confirmEmailOptIn(crm, token, at(3))).toMatchObject({ state: "confirmed" });
    expect(await consents(customerId, "email")).toHaveLength(1);
    await stopEmailPromo(crm, merchantId, customerId, at(4));
    expect(await confirmEmailOptIn(crm, token, at(5))).toMatchObject({ state: "confirmed" });
    expect((await consents(customerId, "email")).map((c) => [c.granted, c.source])).toEqual([
      [true, "email_confirm"],
      [false, "unsubscribe"],
    ]);
    const log = await crm.selectFrom("crm_unsubscribe_log").select(["via", "changed"]).where("customer_id", "=", customerId).execute();
    expect(log).toEqual([{ via: "poin_saya", changed: true }]);
    expect(emailStatusKind(await emailOptInStatus(crm, merchantId, customerId, at(6)))).toBe("stopped");
  });

  it("an expired link and one replaced by a newer request change nothing", async () => {
    const customerId = await guest();
    await request(customerId, "lama@contoh.id", true);
    const expired = tokenOf(sender.sent.at(-1)!);
    const late = at(1 + EMAIL_CONFIRM_HOURS * 60);
    expect(await emailOptInLink(crm, expired, late)).toMatchObject({ state: "expired" });
    expect(await confirmEmailOptIn(crm, expired, late)).toMatchObject({ state: "expired" });

    await request(customerId, "lama@contoh.id", true, at(10));
    const replaced = tokenOf(sender.sent.at(-1)!);
    await request(customerId, "baru@contoh.id", true, at(20));
    const latest = tokenOf(sender.sent.at(-1)!);
    expect(await confirmEmailOptIn(crm, replaced, at(21))).toMatchObject({ state: "replaced" });
    expect(await emails(customerId)).toEqual([]);
    expect(await consents(customerId, "email")).toEqual([]);
    expect(await confirmEmailOptIn(crm, latest, at(22))).toMatchObject({ state: "confirmed" });
    expect((await emails(customerId)).map((e) => e.value)).toEqual(["baru@contoh.id"]);
    // A malformed or unknown token reads as invalid and writes nothing.
    expect(await confirmEmailOptIn(crm, "seo_bukan", at(22))).toMatchObject({ state: "invalid", merchantId: null });
    expect(await confirmEmailOptIn(crm, `seo_${"A".repeat(43)}`, at(22))).toMatchObject({ state: "invalid" });
  });

  it("is idempotent: the same request inside a minute sends nothing new", async () => {
    const customerId = await guest();
    const before = sender.sent.length;
    const first = await request(customerId, "dobel@contoh.id", false, at(1));
    const again = await request(customerId, "dobel@contoh.id", false, new Date(at(1).getTime() + 30_000));
    expect(again).toEqual({ expiresAt: first.expiresAt, repeat: true });
    expect(sender.sent).toHaveLength(before + 1);
    expect(await crm.selectFrom("crm_email_optins").select("id").where("customer_id", "=", customerId).execute()).toHaveLength(1);
    // A changed box is a new request.
    await request(customerId, "dobel@contoh.id", true, new Date(at(1).getTime() + 40_000));
    expect(sender.sent).toHaveLength(before + 2);
  });

  it("keeps the promo choice apart: unticked attaches the address without promos, and turns earlier promos off", async () => {
    const customerId = await guest();
    await request(customerId, "tanpa@contoh.id", false);
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(2));
    expect(await emails(customerId)).toHaveLength(1);
    expect(await consents(customerId, "email")).toEqual([]);
    expect(emailStatusKind(await emailOptInStatus(crm, merchantId, customerId, at(3)))).toBe("none");

    await request(customerId, "promo@contoh.id", true, at(10));
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(11));
    await request(customerId, "kantor@contoh.id", false, at(20));
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(21));
    // The newest confirmed address is where promos would go, and the guest said no for it.
    expect((await consents(customerId, "email")).map((c) => [c.granted, c.source])).toEqual([
      [true, "email_confirm"],
      [false, "email_confirm"],
    ]);
  });

  it("answers the same and sends nothing for another customer's address; the press keeps it with its owner", async () => {
    const owner = await guest();
    await request(owner, "punya@contoh.id", true);
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(2));
    const stranger = await guest();
    const before = sender.sent.length;
    const answer = await request(stranger, "punya@contoh.id", true, at(5));
    expect(answer).toEqual({ expiresAt: new Date(at(5).getTime() + EMAIL_CONFIRM_HOURS * 3_600_000), repeat: false });
    expect(sender.sent).toHaveLength(before);
    expect((await crm.selectFrom("crm_email_optins").select("skipped_reason").where("customer_id", "=", stranger).executeTakeFirstOrThrow()).skipped_reason).toBe("address_taken");
    // The guest's status reads like any request waiting for its link.
    expect(emailStatusKind(await emailOptInStatus(crm, merchantId, stranger, at(6)))).toBe("pending");

    // Taken between the request and the press: refused, nothing moves.
    const late = await guest();
    await request(late, "rebutan@contoh.id", true, at(7));
    const token = tokenOf(sender.sent.at(-1)!);
    await identifyCustomer(crm, merchantId, { phone: "+6281277700999", email: "rebutan@contoh.id" }, at(8));
    expect(await confirmEmailOptIn(crm, token, at(9))).toMatchObject({ state: "address_taken" });
    expect(await emails(late)).toEqual([]);
    expect(await consents(late, "email")).toEqual([]);
  });

  it("leaves suppression alone: no email to a hard bounce, and a confirmed complaint address gets no promo", async () => {
    await suppressAddress(crm, merchantId, "mental@contoh.id", "hard_bounce", null, at(0));
    const bounced = await guest();
    const before = sender.sent.length;
    await request(bounced, "mental@contoh.id", true);
    expect(sender.sent).toHaveLength(before);
    expect((await crm.selectFrom("crm_email_optins").select("skipped_reason").where("customer_id", "=", bounced).executeTakeFirstOrThrow()).skipped_reason).toBe("email_bounced");

    await suppressAddress(crm, merchantId, "spam@contoh.id", "complaint", null, at(0));
    const complained = await guest();
    await request(complained, "spam@contoh.id", true);
    expect(await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(2))).toMatchObject({ state: "confirmed", blocked: "complaint" });
    expect(await crm.selectFrom("crm_email_suppressions").select("reason").where("merchant_id", "=", merchantId).orderBy("reason").execute()).toEqual([
      { reason: "complaint" },
      { reason: "hard_bounce" },
    ]);
    const status = await emailOptInStatus(crm, merchantId, complained, at(3));
    expect(status.promo).toBe("stopped");
    expect(emailStatusKind(status)).toBe("stopped");
  });

  it(`sends at most ${EMAIL_OPTIN_ADDRESS_PER_HOUR} emails an hour to one address, whoever asks, with the same answer`, async () => {
    const before = sender.sent.length;
    for (let i = 0; i < EMAIL_OPTIN_ADDRESS_PER_HOUR + 1; i++) {
      const answer = await request(await guest(), "banjir@contoh.id", true, at(30 + i));
      expect(answer.repeat).toBe(false);
    }
    expect(sender.sent).toHaveLength(before + EMAIL_OPTIN_ADDRESS_PER_HOUR);
    const reasons = await crm.selectFrom("crm_email_optins").select("skipped_reason").where("address", "=", "banjir@contoh.id").orderBy("requested_at").execute();
    expect(reasons.at(-1)!.skipped_reason).toBe("address_limit");
    // An hour later the address may get one again.
    await request(await guest(), "banjir@contoh.id", true, at(95));
    expect(sender.sent).toHaveLength(before + EMAIL_OPTIN_ADDRESS_PER_HOUR + 1);
  });

  it("writes to a test customer only at an address on the owner's test list (ADR-079)", async () => {
    const tester = await addTestCustomer(crm, merchantId, { name: "QA", phone: "+6281299990077", email: "", whatsappConsent: false, emailConsent: false }, null, at(0));
    const before = sender.sent.length;
    await request(tester, "qa-pribadi@contoh.id", true, at(1));
    expect(sender.sent).toHaveLength(before);
    expect((await crm.selectFrom("crm_email_optins").select("skipped_reason").where("customer_id", "=", tester).executeTakeFirstOrThrow()).skipped_reason).toBe("test_customer");
    await request(tester, "owner@kedai.test", true, at(5));
    expect(sender.sent.at(-1)!.to).toBe("owner@kedai.test");
    expect(await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(6))).toMatchObject({ state: "confirmed" });
    expect(emailStatusKind(await emailOptInStatus(crm, merchantId, tester, at(7)))).toBe("active");
    // Off the list again: the next request sends nothing.
    list = { phones: new Set(), emails: new Set() };
    const count = sender.sent.length;
    await request(tester, "owner@kedai.test", false, at(10));
    expect(sender.sent).toHaveLength(count);
    list = { phones: new Set(), emails: new Set(["owner@kedai.test"]) };
  });

  it("keeps merchants apart: the same address is free at another merchant", async () => {
    const here = await guest();
    await request(here, "dua@contoh.id", true);
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(2));
    const there = await guest(otherMerchantId);
    const before = sender.sent.length;
    await request(there, "dua@contoh.id", true, at(3), otherMerchantId);
    expect(sender.sent).toHaveLength(before + 1);
    expect(await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(4))).toMatchObject({ state: "confirmed", merchantId: otherMerchantId });
  });

  it("a failed send is answered the same and recorded; the guest can ask again", async () => {
    const customerId = await guest();
    sender.failNext = true;
    const answer = await request(customerId, "gagal@contoh.id", true);
    expect(answer.repeat).toBe(false);
    expect((await crm.selectFrom("crm_email_optins").select("skipped_reason").where("customer_id", "=", customerId).executeTakeFirstOrThrow()).skipped_reason).toBe("send_failed");
    const before = sender.sent.length;
    await request(customerId, "gagal@contoh.id", true, at(5));
    expect(sender.sent).toHaveLength(before + 1);
  });

  it("erasing the customer removes the requests, and unconfirmed ones are purged a day after they expire", async () => {
    const erased = await guest();
    await request(erased, "hapus@contoh.id", true);
    await eraseCustomer(crm, merchantId, erased, null, at(2));
    expect(await crm.selectFrom("crm_email_optins").select("id").where("customer_id", "=", erased).execute()).toEqual([]);

    const kept = await guest();
    await request(kept, "tetap@contoh.id", true);
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(2));
    const stale = await guest();
    await request(stale, "basi@contoh.id", true);
    await purgeEmailOptIns(crm, at(1 + (EMAIL_CONFIRM_HOURS + 25) * 60));
    expect(await crm.selectFrom("crm_email_optins").select("id").where("customer_id", "=", stale).execute()).toEqual([]);
    expect(await crm.selectFrom("crm_email_optins").select("id").where("customer_id", "=", kept).execute()).toHaveLength(1);
  });
});
