import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { suppressAddress } from "@/server/crm/email-suppression";
import { applyConsentRequest, changeConsentByToken, unsubscribeState } from "@/server/crm/unsubscribe";
import { signUnsubscribeToken } from "@/server/crm/unsubscribe-token";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * Unsubscribing from a promo email link (#535) against PostgreSQL: consent is withdrawn once however
 * often the link is posted, every request leaves a log row, undo only reverses an unsubscribe, and a
 * token reaches only its own merchant's customer.
 */

const env = { CRM_UNSUBSCRIBE_SECRET: "u".repeat(40) };
const T0 = new Date("2026-10-20T03:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

describe.skipIf(!testDatabaseUrl)("email unsubscribe against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  let seq = 0;

  const subscriber = async (merchant: Menu = menu) => {
    const customerId = (await identifyCustomer(crm, merchant.merchantId, { email: `tamu${++seq}@contoh.test` }, T0))!.customerId;
    await recordConsent(crm, merchant.merchantId, customerId, "email", true, "checkout", null, T0);
    return { customerId, email: `tamu${seq}@contoh.test`, token: signUnsubscribeToken({ merchantId: merchant.merchantId, customerId, channel: "email" }, env)! };
  };
  const consents = (customerId: string) => db.selectFrom("crm_consents").select(["granted", "source"]).where("customer_id", "=", customerId).orderBy("id").execute();
  const log = (customerId: string) => db.selectFrom("crm_unsubscribe_log").select(["action", "via", "changed"]).where("customer_id", "=", customerId).orderBy("id").execute();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
    other = await seedMerchant(db, "kopi-lain");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("withdraws email promo consent once, however often the one-click link is posted, and logs each post", async () => {
    const { customerId, token } = await subscriber();
    expect(await unsubscribeState(crm, token, env)).toMatchObject({ customerId, subscribed: true, canUndo: false });
    const first = await changeConsentByToken(crm, token, "withdraw", "one_click", at(1), env);
    const again = await changeConsentByToken(crm, token, "withdraw", "one_click", at(2), env);
    expect(first).toMatchObject({ subscribed: false, canUndo: true });
    expect(again).toMatchObject({ subscribed: false, canUndo: true });
    expect(await consents(customerId)).toEqual([
      { granted: true, source: "checkout" },
      { granted: false, source: "unsubscribe" },
    ]);
    expect(await log(customerId)).toEqual([
      { action: "withdraw", via: "one_click", changed: true },
      { action: "withdraw", via: "one_click", changed: false },
    ]);
    const current = await db.selectFrom("crm_current_consents").select("granted").where("customer_id", "=", customerId).where("channel", "=", "email").executeTakeFirstOrThrow();
    expect(current.granted).toBe(false);
  });

  it("writes one consent row when two one-click posts arrive at once", async () => {
    const { customerId, token } = await subscriber();
    await Promise.all([changeConsentByToken(crm, token, "withdraw", "one_click", at(1), env), changeConsentByToken(crm, token, "withdraw", "one_click", at(1), env)]);
    expect((await consents(customerId)).filter((c) => !c.granted)).toHaveLength(1);
    expect(await log(customerId)).toHaveLength(2);
  });

  it("lets the page undo an unsubscribe, and only an unsubscribe", async () => {
    const { customerId, token } = await subscriber();
    await changeConsentByToken(crm, token, "withdraw", "page", at(1), env);
    expect(await changeConsentByToken(crm, token, "undo", "page", at(2), env)).toMatchObject({ subscribed: true, canUndo: false });
    expect((await consents(customerId)).at(-1)).toEqual({ granted: true, source: "unsubscribe" });

    // Withdrawn by staff, or never given: the link cannot grant it.
    const byStaff = await subscriber();
    await recordConsent(crm, menu.merchantId, byStaff.customerId, "email", false, "studio", null, at(1));
    expect(await changeConsentByToken(crm, byStaff.token, "undo", "page", at(2), env)).toMatchObject({ subscribed: false, canUndo: false });
    const never = (await identifyCustomer(crm, menu.merchantId, { email: "belum@contoh.test" }, T0))!.customerId;
    const neverToken = signUnsubscribeToken({ merchantId: menu.merchantId, customerId: never, channel: "email" }, env)!;
    expect(await changeConsentByToken(crm, neverToken, "undo", "page", at(2), env)).toMatchObject({ subscribed: false, canUndo: false });
    expect(await consents(never)).toEqual([]);
    expect(await log(never)).toEqual([{ action: "undo", via: "page", changed: false }]);
  });

  it("refuses a forged token and one signed with another secret, and changes nothing", async () => {
    const { customerId, token } = await subscriber();
    expect(await changeConsentByToken(crm, token, "withdraw", "one_click", at(1), { CRM_UNSUBSCRIBE_SECRET: "x".repeat(40) })).toBeNull();
    expect(await changeConsentByToken(crm, `${token.slice(0, -2)}AA`, "withdraw", "one_click", at(1), env)).toBeNull();
    expect(await unsubscribeState(crm, "v1.bukan.token", env)).toBeNull();
    expect(await consents(customerId)).toEqual([{ granted: true, source: "checkout" }]);
    expect(await log(customerId)).toEqual([]);
  });

  it("keeps merchants apart: a customer id under another merchant's id is not found", async () => {
    const theirs = await subscriber(other);
    const crossed = signUnsubscribeToken({ merchantId: menu.merchantId, customerId: theirs.customerId, channel: "email" }, env)!;
    expect(await changeConsentByToken(crm, crossed, "withdraw", "one_click", at(1), env)).toBeNull();
    expect(await consents(theirs.customerId)).toEqual([{ granted: true, source: "checkout" }]);
  });

  it("touches only the channel in the token", async () => {
    const { customerId, token } = await subscriber();
    await recordConsent(crm, menu.merchantId, customerId, "whatsapp", true, "checkout", null, T0);
    await changeConsentByToken(crm, token, "withdraw", "one_click", at(1), env);
    const whatsapp = await db.selectFrom("crm_current_consents").select("granted").where("customer_id", "=", customerId).where("channel", "=", "whatsapp").executeTakeFirstOrThrow();
    expect(whatsapp.granted).toBe(true);
  });

  it("offers no undo after a spam complaint, and says promos stay off even if consent is given again (QA #546 S3-1)", async () => {
    const { customerId, email, token } = await subscriber();
    // What the Resend webhook does on email.complained.
    await suppressAddress(crm, menu.merchantId, email, "complaint", null, at(1));
    await inTransaction(crm, (trx) => applyConsentRequest(trx, { merchantId: menu.merchantId, customerId, channel: "email", action: "withdraw", via: "complaint", now: at(1) }));
    expect(await unsubscribeState(crm, token, env)).toMatchObject({ subscribed: false, canUndo: false, blocked: "complaint" });
    expect(await changeConsentByToken(crm, token, "undo", "page", at(2), env)).toMatchObject({ subscribed: false, canUndo: false, blocked: "complaint" });
    expect((await consents(customerId)).at(-1)).toEqual({ granted: false, source: "unsubscribe" });
    // Consent given again at checkout does not lift the complaint: the page must not claim promos arrive.
    await recordConsent(crm, menu.merchantId, customerId, "email", true, "checkout", null, at(3));
    expect(await unsubscribeState(crm, token, env)).toMatchObject({ subscribed: true, blocked: "complaint" });
  });

  it("says when the address bounced, and leaves a WhatsApp token unaffected by email suppression", async () => {
    const { customerId, email, token } = await subscriber();
    await suppressAddress(crm, menu.merchantId, email, "hard_bounce", null, at(1));
    expect(await unsubscribeState(crm, token, env)).toMatchObject({ blocked: "bounced" });
    const wa = signUnsubscribeToken({ merchantId: menu.merchantId, customerId, channel: "whatsapp" }, env)!;
    expect(await unsubscribeState(crm, wa, env)).toMatchObject({ blocked: null });
  });
});
