import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely, KyselyPlugin, PluginTransformQueryArgs, PluginTransformResultArgs, QueryResult, RootOperationNode, UnknownRow } from "kysely";
import type { DB } from "@/server/db/types";
import type { EmailSender, TestList } from "@/server/crm/contracts";
import { eraseCustomer, identifyCustomer, recordConsent } from "@/server/crm/customers";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { applyResendWebhook } from "@/server/crm/email-events";
import {
  confirmEmailOptIn,
  dispatchEmailOptIns,
  EMAIL_OPTIN_ADDRESS_PER_HOUR,
  EMAIL_OPTIN_KEEP_DAYS,
  EMAIL_OPTIN_MAX_ATTEMPTS,
  EMAIL_STATUS_LABELS,
  emailOptInLink,
  emailOptInStatus,
  emailStatusKind,
  emailStatusNote,
  optInEmail,
  optInToken,
  purgeEmailOptIns,
  requestEmailOptIn,
  stopEmailPromo,
  type EmailOptInStatus,
  type OptInDispatch,
} from "@/server/crm/email-optin";
import { suppressAddress } from "@/server/crm/email-suppression";
import { enqueueMessage, getTemplate, saveTemplate, type MessageSender, type OutgoingMessage } from "@/server/crm/messaging";
import { ProviderError } from "@/server/crm/sender";
import { addTestCustomer } from "@/server/crm/test-customers";
import { EMAIL_CONFIRM_HOURS, EMAIL_PROMO_TEXT_VERSION } from "@/lib/crm/email-optin-text";
import { freshDatabase, seedMerchant, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * Optional email in Poin saya with double opt-in (#630 part a, ADR-080), against PostgreSQL: the token
 * (hashed, once, expiring, replaced by a newer one), idempotent requests, the send job that runs after
 * the guest's answer, the promo consent apart from WhatsApp, suppression left alone and fed by Resend's
 * events on the confirmation email, the per-address limit, the answer that never tells whose address it
 * is, and test customers written to only on the owner's test list.
 */

const T0 = new Date("2026-10-28T03:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const BASE = "https://studio.servana.example";
const SECRET = "uji-rahasia-tanda-tangan-crm-630-panjangnya-cukup";

class Capture implements MessageSender {
  readonly channels = ["email"] as const;
  readonly sent: OutgoingMessage[] = [];
  readonly ids: string[] = [];
  /** Sends that throw before one goes through. */
  failures = 0;
  async send(message: OutgoingMessage) {
    if (this.failures > 0) {
      this.failures--;
      throw new ProviderError("provider down", true);
    }
    this.sent.push(message);
    this.ids.push(message.id);
    return { providerMessageId: `cap-${message.id}` };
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

describe("the confirmation email (PM CRM review of #649)", () => {
  const link = `${BASE}/admin/email/konfirmasi/seo_${"a".repeat(43)}`;
  const email = optInEmail({ name: "Kedai Uji", wantsPromo: true, link, identity: { senderName: "Kedai Uji", address: null, contact: null }, brand: null });

  it("shows the button and a short fallback link in HTML, never the long url as text", () => {
    expect(email.html).toContain(`href="${link}"`);
    expect(email.html).toContain(">Konfirmasi email<");
    expect(email.html).toContain("Tombol tidak bisa ditekan? Buka tautan konfirmasi");
    // The url is only ever an attribute, never text a mail app lays out.
    expect(email.html.split(`href="${link}"`).join("")).not.toContain(link);
    expect(email.html).toContain("overflow-wrap:anywhere");
  });

  it("keeps the url in the plain-text part, which has no button", () => {
    expect(email.text).toContain(`Konfirmasi email: ${link}`);
  });

  it("says in the footer that nothing changes for someone who did not ask, with no unsubscribe link", () => {
    const sentence = "Kalau bukan kamu yang minta, abaikan email ini. Tidak ada yang berubah.";
    expect(email.html).toContain(sentence);
    expect(email.text).toContain(sentence);
    expect(email.html).not.toContain("Berhenti terima promo");
    expect(email.headers).toEqual({});
  });
});

describe("Studio's email status line (Hermes on #649, ADR-080)", () => {
  const fmt = { show: (a: string) => a, date: () => "28 Okt 2026", dateTime: () => "30 Okt 2026, 10.00" };
  const status = (over: Partial<EmailOptInStatus>): EmailOptInStatus => ({ promo: "none", address: null, unconfirmed: false, pending: null, consent: null, ...over });

  it("an address confirmed without the promo box reads as linked, not as an empty field", () => {
    const linked = status({ address: "rani@contoh.id" });
    expect(emailStatusKind(linked)).toBe("linked");
    expect(EMAIL_STATUS_LABELS.linked.label).toBe("Email terhubung");
    expect(emailStatusNote(linked, fmt)).toBe("rani@contoh.id · email terhubung, promo email tidak dipilih");
    expect(emailStatusNote(status({}), fmt)).toBe("Tamu bisa mengisi email dan memilih mau terima promo di Poin saya");
  });

  it("names the stop from Poin saya apart from an unsubscribe link, and keeps a consent given in Studio before ADR-080", () => {
    const stopped = status({ promo: "stopped", address: "rani@contoh.id", consent: { granted: false, source: "poin_saya", recordedAt: T0 } });
    expect(emailStatusNote(stopped, fmt)).toBe("rani@contoh.id · berhenti 28 Okt 2026 lewat berhenti dari Poin saya");
    const legacy = status({ promo: "active", address: "lama@contoh.id", consent: { granted: true, source: "studio", recordedAt: T0 } });
    expect(emailStatusKind(legacy)).toBe("active");
    expect(emailStatusNote(legacy, fmt)).toBe("lama@contoh.id · setuju 28 Okt 2026 lewat Studio");
  });

  it("says when a confirmation is still waiting to be sent", () => {
    const pending = status({ pending: { address: "baru@contoh.id", wantsPromo: true, requestedAt: T0, expiresAt: at(60), expired: false, skippedReason: null, sentAt: null } });
    expect(emailStatusNote(pending, fmt)).toBe("baru@contoh.id · tautan berlaku sampai 30 Okt 2026, 10.00 · email konfirmasi menunggu dikirim");
  });
});

/** Every query a request runs, with its values blanked, to compare two requests' paths. */
class QueryShapes implements KyselyPlugin {
  readonly shapes: string[] = [];
  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    this.shapes.push(JSON.stringify(args.node, (key, value) => (key === "value" || key === "values" || key === "parameters" ? "?" : value)));
    return args.node;
  }
  async transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
    return args.result;
  }
}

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
  const deps: OptInDispatch = { sender, emailSender: async () => emailSender, baseUrl: BASE, secret: SECRET };
  /** Reads of the owner's test list; in the app each is a query, so every request makes one. */
  let listReads = 0;
  const check = () => ({
    secret: SECRET,
    testList: async () => {
      listReads++;
      return list;
    },
  });

  async function guest(merchant = merchantId): Promise<string> {
    const phone = `+62812700${String(++phoneSeq).padStart(5, "0")}`;
    return (await identifyCustomer(crm, merchant, { phone, name: "Rani Putri" }, at(0)))!.customerId;
  }
  const ask = (customerId: string, address: string, wantsPromo: boolean, now = at(1), merchant = merchantId, conn: CrmDb = crm) =>
    requestEmailOptIn(conn, { merchantId: merchant, customerId, address, wantsPromo, now }, check());
  /** The request, then the send job as the route's after-response nudge runs it. */
  const request = async (customerId: string, address: string, wantsPromo: boolean, now = at(1), merchant = merchantId) => {
    const answer = await ask(customerId, address, wantsPromo, now, merchant);
    await dispatchEmailOptIns(crm, deps, now);
    return answer;
  };
  const consents = (customerId: string, channel: "email" | "whatsapp") =>
    crm.selectFrom("crm_consents").select(["granted", "source", "recorded_at"]).where("customer_id", "=", customerId).where("channel", "=", channel).orderBy("id").execute();
  const emails = (customerId: string) => crm.selectFrom("crm_identities").select(["value", "verified_at"]).where("customer_id", "=", customerId).where("kind", "=", "email").execute();
  const optIn = (customerId: string) => crm.selectFrom("crm_email_optins").selectAll().where("customer_id", "=", customerId).orderBy("requested_at", "desc").executeTakeFirstOrThrow();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    merchantId = (await seedMerchant(db, "kedai-optin")).merchantId;
    otherMerchantId = (await seedMerchant(db, "kedai-lain")).merchantId;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("queues the request and sends nothing before the answer; the job sends one email and attaches nothing until the button", async () => {
    const customerId = await guest();
    await recordConsent(crm, merchantId, customerId, "whatsapp", true, "checkout", null, at(0));
    const before = sender.sent.length;
    const result = await ask(customerId, "rani@contoh.id", true);
    expect(result.repeat).toBe(false);
    expect(result.expiresAt).toEqual(new Date(at(1).getTime() + EMAIL_CONFIRM_HOURS * 3_600_000));
    expect(sender.sent).toHaveLength(before);
    expect((await optIn(customerId)).sent_at).toBeNull();
    expect(emailStatusNote(await emailOptInStatus(crm, merchantId, customerId, at(1)), { show: (a) => a, date: String, dateTime: () => "x" })).toContain("menunggu dikirim");

    expect(await dispatchEmailOptIns(crm, deps, at(1))).toEqual({ sent: 1, failed: 0 });
    expect(sender.sent).toHaveLength(before + 1);
    const message = sender.sent.at(-1)!;
    expect(message).toMatchObject({ channel: "email", to: "rani@contoh.id", purpose: "transactional", subject: "Konfirmasi email kamu untuk Kedai Uji" });
    expect(message.email?.html).toContain("Konfirmasi email");
    expect(message.email?.headers).toEqual({});
    const token = tokenOf(message);

    // Only the hash is stored; the token is rebuilt from the row id and the secret, so it never lands in the database.
    const row = await optIn(customerId);
    expect(message.id).toBe(row.id);
    expect(token).toBe(optInToken(SECRET, row.id));
    expect(row.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row).toMatchObject({ address: "rani@contoh.id", wants_promo: true, text_version: EMAIL_PROMO_TEXT_VERSION, source: "poin_saya", skipped_reason: null, attempts: 1, provider_message_id: `cap-${row.id}` });
    expect(row.sent_at).toEqual(at(1));
    // Sent once: a second run finds nothing due.
    expect(await dispatchEmailOptIns(crm, deps, at(2))).toEqual({ sent: 0, failed: 0 });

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

  it("answers by the same queries, and sends nothing, whether the email will go or is held back (no timing tell)", async () => {
    // Held-back cases: another customer's address, a hard bounce, a test customer off the list, the address limit.
    const owner = await guest();
    await request(owner, "dipakai@contoh.id", true);
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(2));
    await suppressAddress(crm, merchantId, "menolak@contoh.id", "hard_bounce", null, at(0));
    const tester = await addTestCustomer(crm, merchantId, { name: "QA", phone: "+6281299990011", email: "", whatsappConsent: false, emailConsent: false }, null, at(0));
    for (let i = 0; i < EMAIL_OPTIN_ADDRESS_PER_HOUR; i++) await ask(await guest(), "penuh@contoh.id", true, at(40));
    await dispatchEmailOptIns(crm, deps, at(40));

    const cases: [string, string, string | null][] = [
      [await guest(), "bebas@contoh.id", null],
      [await guest(), "dipakai@contoh.id", "address_taken"],
      [await guest(), "menolak@contoh.id", "email_bounced"],
      [tester, "qa-luar@contoh.id", "test_customer"],
      [await guest(), "penuh@contoh.id", "address_limit"],
    ];
    const shapes: string[][] = [];
    for (const [customerId, address, reason] of cases) {
      const plugin = new QueryShapes();
      const before = sender.sent.length;
      const reads = listReads;
      const answer = await ask(customerId, address, true, at(41), merchantId, crmDb(db.withPlugin(plugin)));
      expect(listReads).toBe(reads + 1);
      expect(answer).toEqual({ expiresAt: new Date(at(41).getTime() + EMAIL_CONFIRM_HOURS * 3_600_000), repeat: false });
      expect(sender.sent).toHaveLength(before);
      expect((await optIn(customerId)).skipped_reason).toBe(reason);
      shapes.push(plugin.shapes);
    }
    expect(shapes[0].length).toBeGreaterThan(5);
    for (const other of shapes.slice(1)) expect(other).toEqual(shapes[0]);
    // Only the free address is sent, by the job.
    const before = sender.sent.length;
    await dispatchEmailOptIns(crm, deps, at(41));
    expect(sender.sent.slice(before).map((m) => m.to)).toEqual(["bebas@contoh.id"]);
  });

  it("the job never sends a request replaced or expired before it ran, and two runs at once send each email once", async () => {
    const replaced = await guest();
    await ask(replaced, "lama-sekali@contoh.id", true, at(50));
    await ask(replaced, "baru-sekali@contoh.id", true, at(50.5));
    const expired = await guest();
    await ask(expired, "telat@contoh.id", true, at(50));
    const extra = await guest();
    await ask(extra, "paralel@contoh.id", false, at(50));
    const before = sender.sent.length;
    await dispatchEmailOptIns(crm, deps, at(50 + EMAIL_CONFIRM_HOURS * 60 + 1)).then(() => undefined);
    expect(sender.sent).toHaveLength(before);
    // Inside the time, two runs at once: the claim's lock and lease give each row to one of them.
    const runs = await Promise.all([dispatchEmailOptIns(crm, deps, at(51)), dispatchEmailOptIns(crm, deps, at(51))]);
    expect(runs[0].sent + runs[1].sent).toBe(3);
    const to = sender.sent.slice(before).map((m) => m.to).sort();
    expect(to).toEqual(["baru-sekali@contoh.id", "paralel@contoh.id", "telat@contoh.id"]);
  });

  it(`retries a failed send with backoff and gives up after ${EMAIL_OPTIN_MAX_ATTEMPTS} attempts; the guest can ask again`, async () => {
    const customerId = await guest();
    await ask(customerId, "gagal@contoh.id", true, at(60));
    sender.failures = EMAIL_OPTIN_MAX_ATTEMPTS;
    expect(await dispatchEmailOptIns(crm, deps, at(60))).toEqual({ sent: 0, failed: 0 });
    expect(await optIn(customerId)).toMatchObject({ attempts: 1, skipped_reason: null, sent_at: null });
    // Not due again before the backoff.
    await dispatchEmailOptIns(crm, deps, at(61));
    expect((await optIn(customerId)).attempts).toBe(1);
    await dispatchEmailOptIns(crm, deps, at(63));
    expect(await dispatchEmailOptIns(crm, deps, at(80))).toEqual({ sent: 0, failed: 1 });
    expect(await optIn(customerId)).toMatchObject({ attempts: EMAIL_OPTIN_MAX_ATTEMPTS, skipped_reason: "send_failed", sent_at: null });
    const before = sender.sent.length;
    await request(customerId, "gagal@contoh.id", true, at(90));
    expect(sender.sent).toHaveLength(before + 1);
    // A provider that refuses for good gives up at once.
    const refused = await guest();
    await ask(refused, "ditolak@contoh.id", true, at(95));
    const once: MessageSender = { channels: ["email"], send: async () => Promise.reject(new ProviderError("bad address", false)) };
    expect(await dispatchEmailOptIns(crm, { ...deps, sender: once }, at(95))).toEqual({ sent: 0, failed: 1 });
    expect((await optIn(refused)).skipped_reason).toBe("send_failed");
  });

  it("sends nothing without a sender, an https page or the signing secret", async () => {
    const customerId = await guest();
    await ask(customerId, "tunggu@contoh.id", true, at(100));
    for (const missing of [{ sender: null }, { baseUrl: null }, { secret: null }]) {
      expect(await dispatchEmailOptIns(crm, { ...deps, ...missing }, at(100))).toEqual({ sent: 0, failed: 0 });
    }
    expect((await optIn(customerId)).attempts).toBe(0);
  });

  it("a hard bounce or complaint on a confirmation email suppresses the address (not unknown_message)", async () => {
    const event = (id: string, type: string, emailId: string, bounce?: string) =>
      applyResendWebhook(crm, { eventId: id, body: { type, data: { email_id: emailId, to: ["x@contoh.id"], ...(bounce ? { bounce: { type: bounce } } : {}) } }, now: at(110) });
    const outcome = async (id: string) => crm.selectFrom("crm_email_events").select(["outcome", "merchant_id", "message_id"]).where("provider_event_id", "=", id).executeTakeFirstOrThrow();

    const bounced = await guest();
    await request(bounced, "hilang@contoh.id", true, at(105));
    const bouncedRow = await optIn(bounced);
    expect(await event("ev-delivered", "email.delivered", bouncedRow.provider_message_id!)).toBe("delivered");
    expect(await event("ev-soft", "email.bounced", bouncedRow.provider_message_id!, "Transient")).toBe("soft_bounce");
    expect(await event("ev-hard", "email.bounced", bouncedRow.provider_message_id!, "Permanent")).toBe("suppressed");
    expect(await outcome("ev-hard")).toEqual({ outcome: "suppressed", merchant_id: merchantId, message_id: null });
    // The address takes no email any more: the next request is held back.
    const again = await guest();
    await request(again, "hilang@contoh.id", true, at(111));
    expect((await optIn(again)).skipped_reason).toBe("email_bounced");

    // A complaint before the press: promos suppressed and the link stops working.
    const complained = await guest();
    await request(complained, "spam-konfirmasi@contoh.id", true, at(112));
    const token = tokenOf(sender.sent.at(-1)!);
    expect(await event("ev-complaint", "email.complained", (await optIn(complained)).provider_message_id!)).toBe("suppressed");
    expect(await confirmEmailOptIn(crm, token, at(113))).toMatchObject({ state: "replaced" });
    expect(await emails(complained)).toEqual([]);

    // A complaint after the press: the address is the customer's, so email promos stop as for any complaint.
    const confirmed = await guest();
    await request(confirmed, "spam-setelah@contoh.id", true, at(114));
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(115));
    expect(await event("ev-complaint-2", "email.complained", (await optIn(confirmed)).provider_message_id!)).toBe("suppressed");
    expect((await consents(confirmed, "email")).map((c) => [c.granted, c.source])).toEqual([
      [true, "email_confirm"],
      [false, "unsubscribe"],
    ]);
    const reasons = await crm.selectFrom("crm_email_suppressions").select("reason").where("merchant_id", "=", merchantId).orderBy("reason").execute();
    expect(reasons.filter((r) => r.reason === "complaint")).toHaveLength(2);
    // An email we never sent still reads as unknown.
    expect(await event("ev-unknown", "email.bounced", "nobody", "Permanent")).toBe("unknown_message");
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

  it("a link works once: pressing again, or after a stop, never gives the consent back; the stop has its own source", async () => {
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
      [false, "poin_saya"],
    ]);
    const log = await crm.selectFrom("crm_unsubscribe_log").select(["via", "changed"]).where("customer_id", "=", customerId).execute();
    expect(log).toEqual([{ via: "poin_saya", changed: true }]);
    const status = await emailOptInStatus(crm, merchantId, customerId, at(6));
    expect(emailStatusKind(status)).toBe("stopped");
    expect(status.consent).toMatchObject({ granted: false, source: "poin_saya" });

    // "Aktifkan lagi": a new request with the box ticked, confirmed by its own link.
    await request(customerId, "sekali@contoh.id", true, at(10));
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(11));
    expect(emailStatusKind(await emailOptInStatus(crm, merchantId, customerId, at(12)))).toBe("active");
  });

  it("an expired link and one replaced by a newer request change nothing; an expired one still reads as expired for weeks", async () => {
    const customerId = await guest();
    await request(customerId, "lama@contoh.id", true);
    const expired = tokenOf(sender.sent.at(-1)!);
    const late = at(1 + EMAIL_CONFIRM_HOURS * 60);
    expect(await emailOptInLink(crm, expired, late)).toMatchObject({ state: "expired" });
    expect(await confirmEmailOptIn(crm, expired, late)).toMatchObject({ state: "expired" });
    // Kept past the daily purge, so the page says "lewat 48 jam" and not "rusak".
    await purgeEmailOptIns(crm, at(1 + (EMAIL_CONFIRM_HOURS + 48) * 60));
    expect(await emailOptInLink(crm, expired, at(1 + (EMAIL_CONFIRM_HOURS + 48) * 60))).toMatchObject({ state: "expired" });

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

  it("is idempotent: the same request inside a minute queues and sends nothing new", async () => {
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
    // Studio reads it as a linked address, not as an empty field (Hermes on #649).
    expect(emailStatusKind(await emailOptInStatus(crm, merchantId, customerId, at(3)))).toBe("linked");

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

  it("a consent given in Studio before ADR-080 on an address never confirmed sends no promo, and says so (ADR-082)", async () => {
    const customerId = (await identifyCustomer(crm, merchantId, { phone: "+6281277701234", email: "studio@contoh.id", name: "Pelanggan Lama" }, at(0)))!.customerId;
    await recordConsent(crm, merchantId, customerId, "email", true, "studio", null, at(0));
    const status = await emailOptInStatus(crm, merchantId, customerId, at(1));
    expect(status).toMatchObject({ promo: "none", unconfirmed: true, address: "studio@contoh.id", consent: { granted: true, source: "studio" } });
    expect(emailStatusKind(status)).toBe("pending");
    expect(emailStatusNote(status, { show: (a) => a, date: () => "28 Okt 2026", dateTime: String })).toBe(
      "studio@contoh.id · setuju 28 Okt 2026 lewat Studio · email belum dikonfirmasi, jadi promo email belum dikirim. Tamu bisa mengonfirmasi lewat Poin saya",
    );
    // Once the address is confirmed, the same consent is Aktif.
    await crm.updateTable("crm_identities").set({ verified_at: at(2) }).where("customer_id", "=", customerId).where("kind", "=", "email").execute();
    const confirmed = await emailOptInStatus(crm, merchantId, customerId, at(3));
    expect(confirmed).toMatchObject({ promo: "active", unconfirmed: false });
    expect(emailStatusNote(confirmed, { show: (a) => a, date: () => "28 Okt 2026", dateTime: String })).toBe("studio@contoh.id · setuju 28 Okt 2026 lewat Studio");
  });

  it("the press keeps another customer's address with its owner", async () => {
    const late = await guest();
    await request(late, "rebutan@contoh.id", true, at(7));
    const token = tokenOf(sender.sent.at(-1)!);
    await identifyCustomer(crm, merchantId, { phone: "+6281277700999", email: "rebutan@contoh.id" }, at(8));
    expect(await confirmEmailOptIn(crm, token, at(9))).toMatchObject({ state: "address_taken" });
    expect(await emails(late)).toEqual([]);
    expect(await consents(late, "email")).toEqual([]);
    // The guest's status reads like any request waiting for its link.
    expect(emailStatusKind(await emailOptInStatus(crm, merchantId, late, at(10)))).toBe("pending");
  });

  it("leaves suppression alone: a confirmed complaint address gets no promo", async () => {
    await suppressAddress(crm, merchantId, "spam@contoh.id", "complaint", null, at(0));
    const complained = await guest();
    await request(complained, "spam@contoh.id", true);
    expect(await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(2))).toMatchObject({ state: "confirmed", blocked: "complaint" });
    const status = await emailOptInStatus(crm, merchantId, complained, at(3));
    expect(status.promo).toBe("stopped");
    expect(emailStatusKind(status)).toBe("stopped");
  });

  it(`sends at most ${EMAIL_OPTIN_ADDRESS_PER_HOUR} emails an hour to one address, whoever asks`, async () => {
    const before = sender.sent.length;
    for (let i = 0; i < EMAIL_OPTIN_ADDRESS_PER_HOUR + 1; i++) {
      const answer = await request(await guest(), "banjir@contoh.id", true, at(130 + i));
      expect(answer.repeat).toBe(false);
    }
    expect(sender.sent).toHaveLength(before + EMAIL_OPTIN_ADDRESS_PER_HOUR);
    const reasons = await crm.selectFrom("crm_email_optins").select("skipped_reason").where("address", "=", "banjir@contoh.id").orderBy("requested_at").execute();
    expect(reasons.at(-1)!.skipped_reason).toBe("address_limit");
    // An hour later the address may get one again.
    await request(await guest(), "banjir@contoh.id", true, at(195));
    expect(sender.sent).toHaveLength(before + EMAIL_OPTIN_ADDRESS_PER_HOUR + 1);
  });

  it("writes to a test customer only at an address on the owner's test list (ADR-079)", async () => {
    const tester = await addTestCustomer(crm, merchantId, { name: "QA", phone: "+6281299990077", email: "", whatsappConsent: false, emailConsent: false }, null, at(0));
    const before = sender.sent.length;
    await request(tester, "qa-pribadi@contoh.id", true, at(1));
    expect(sender.sent).toHaveLength(before);
    expect((await optIn(tester)).skipped_reason).toBe("test_customer");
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

  it("a guest's request nudges only its own merchant's confirmations; the tick sends the rest (Hermes on #649)", async () => {
    await ask(await guest(), "sini@contoh.id", true, at(5));
    await ask(await guest(otherMerchantId), "sana@contoh.id", true, at(5), otherMerchantId);
    const before = sender.sent.length;
    await dispatchEmailOptIns(crm, deps, at(5), { merchantId: otherMerchantId });
    expect(sender.sent.slice(before).map((m) => m.to)).toEqual(["sana@contoh.id"]);
    await dispatchEmailOptIns(crm, deps, at(5));
    expect(sender.sent.slice(before).map((m) => m.to)).toEqual(["sana@contoh.id", "sini@contoh.id"]);
  });

  it("queues nothing for an address that cannot be mailed, while an older stored one still finds its customer", async () => {
    await expect(ask(await guest(), "x@y..id", true)).rejects.toMatchObject({ code: "invalid_input", message: "Alamat email belum benar." });
    // Stored before the strict check (normalizeEmail keeps the older rule): typing it again is the same customer.
    const old = (await identifyCustomer(crm, merchantId, { phone: "+6281277709876", email: "lama@toko..id" }, at(0)))!;
    const again = (await identifyCustomer(crm, merchantId, { email: "Lama@Toko..ID" }, at(1)))!;
    expect(again.customerId).toBe(old.customerId);
    expect(await emails(old.customerId)).toMatchObject([{ value: "lama@toko..id" }]);
  });

  it(`erasing the customer removes the requests, and unconfirmed ones are purged ${EMAIL_OPTIN_KEEP_DAYS} days after they expire`, async () => {
    const erased = await guest();
    await request(erased, "hapus@contoh.id", true);
    await eraseCustomer(crm, merchantId, erased, null, at(2));
    expect(await crm.selectFrom("crm_email_optins").select("id").where("customer_id", "=", erased).execute()).toEqual([]);

    const kept = await guest();
    await request(kept, "tetap@contoh.id", true);
    await confirmEmailOptIn(crm, tokenOf(sender.sent.at(-1)!), at(2));
    const stale = await guest();
    await request(stale, "basi@contoh.id", true);
    await purgeEmailOptIns(crm, at(1 + EMAIL_CONFIRM_HOURS * 60 + (EMAIL_OPTIN_KEEP_DAYS - 1) * 1440));
    expect(await crm.selectFrom("crm_email_optins").select("id").where("customer_id", "=", stale).execute()).toHaveLength(1);
    await purgeEmailOptIns(crm, at(1 + EMAIL_CONFIRM_HOURS * 60 + (EMAIL_OPTIN_KEEP_DAYS + 1) * 1440));
    expect(await crm.selectFrom("crm_email_optins").select("id").where("customer_id", "=", stale).execute()).toEqual([]);
    expect(await crm.selectFrom("crm_email_optins").select("id").where("customer_id", "=", kept).execute()).toHaveLength(1);
  });
});
