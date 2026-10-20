import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseResendEvent, redactResendEvent, resendWebhookSecret, verifyResendSignature } from "@/server/crm/providers/resend-webhook";

/*
 * Resend's webhook (#535): bounces and complaints suppress an address, so a forged call must change
 * nothing. Resend signs through Svix; the scheme is rebuilt here from its documentation with node:crypto.
 */

const KEY = Buffer.from("resend-webhook-test-key-32-bytes!!");
const SECRET = `whsec_${KEY.toString("base64")}`;
const NOW = new Date("2026-10-20T10:00:00Z");
const ts = String(Math.floor(NOW.getTime() / 1000));
const BODY = JSON.stringify({ type: "email.bounced", created_at: "2026-10-20T09:59:58Z", data: { email_id: "em_1", to: ["rani@contoh.test"], subject: "Promo", bounce: { type: "Permanent", message: "mailbox unknown" } } });
const sign = (id: string, timestamp: string, body: string, key: Buffer = KEY) => `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
const input = (overrides: Partial<Parameters<typeof verifyResendSignature>[0]> = {}) => ({
  secret: SECRET,
  id: "msg_1",
  timestamp: ts,
  signature: sign("msg_1", ts, BODY),
  body: BODY,
  now: NOW,
  ...overrides,
});

describe("Resend webhook signature", () => {
  it("accepts a body signed with the secret, also among several signatures", () => {
    expect(verifyResendSignature(input())).toBe(true);
    expect(verifyResendSignature(input({ signature: `v1,${Buffer.alloc(32).toString("base64")} ${sign("msg_1", ts, BODY)}` }))).toBe(true);
  });

  it("refuses a changed body, id or timestamp, another key, and a missing header", () => {
    expect(verifyResendSignature(input({ body: BODY.replace("Permanent", "Transient") }))).toBe(false);
    expect(verifyResendSignature(input({ id: "msg_2" }))).toBe(false);
    expect(verifyResendSignature(input({ signature: sign("msg_1", ts, BODY, Buffer.from("another-key-another-key-another!!")) }))).toBe(false);
    expect(verifyResendSignature(input({ signature: sign("msg_1", ts, BODY).replace("v1,", "v2,") }))).toBe(false);
    for (const missing of [{ id: null }, { timestamp: null }, { signature: null }, { secret: null }]) expect(verifyResendSignature(input(missing))).toBe(false);
  });

  it("refuses a signature older or newer than five minutes, so a captured call cannot be replayed later", () => {
    for (const offset of [-301, 301]) {
      const t = String(Math.floor(NOW.getTime() / 1000) + offset);
      expect(verifyResendSignature(input({ timestamp: t, signature: sign("msg_1", t, BODY) }))).toBe(false);
    }
    const t = String(Math.floor(NOW.getTime() / 1000) - 299);
    expect(verifyResendSignature(input({ timestamp: t, signature: sign("msg_1", t, BODY) }))).toBe(true);
    expect(verifyResendSignature(input({ timestamp: "soon", signature: sign("msg_1", "soon", BODY) }))).toBe(false);
  });

  it("reads the secret only in Resend's whsec_ form", () => {
    expect(resendWebhookSecret({ RESEND_WEBHOOK_SECRET: ` ${SECRET} ` })).toBe(SECRET);
    expect(resendWebhookSecret({ RESEND_WEBHOOK_SECRET: "plain-secret" })).toBeNull();
    expect(resendWebhookSecret({ RESEND_WEBHOOK_SECRET: "whsec_" })).toBeNull();
    expect(resendWebhookSecret({})).toBeNull();
  });
});

describe("Resend webhook events", () => {
  it("reads a bounce, a complaint and a delivery", () => {
    expect(parseResendEvent(JSON.parse(BODY))).toEqual({ type: "email.bounced", emailId: "em_1", to: "rani@contoh.test", bounce: "permanent" });
    const transient = JSON.parse(BODY);
    transient.data.bounce.type = "Transient";
    expect(parseResendEvent(transient)).toMatchObject({ bounce: "transient" });
    expect(parseResendEvent({ type: "email.complained", data: { email_id: "em_2", to: ["Rani@Contoh.test"] } })).toEqual({ type: "email.complained", emailId: "em_2", to: "rani@contoh.test", bounce: null });
    expect(parseResendEvent({ type: "email.delivered", data: { email_id: "em_3", to: ["rani@contoh.test"] } })).toMatchObject({ type: "email.delivered" });
  });

  it("calls a bounce without a readable type unknown, and ignores other types and other shapes", () => {
    expect(parseResendEvent({ type: "email.bounced", data: { email_id: "em_1", to: ["rani@contoh.test"] } })).toMatchObject({ bounce: "unknown" });
    expect(parseResendEvent({ type: "email.opened", data: { email_id: "em_1", to: ["a@b.id"] } })).toBeNull();
    for (const bad of [null, [], "x", { type: "email.bounced" }, { type: "email.bounced", data: { to: ["a@b.id"] } }, { type: "email.bounced", data: { email_id: "em", to: "a@b.id" } }]) {
      expect(parseResendEvent(bad)).toBeNull();
    }
  });

  it("keeps what an audit needs and masks the subject and any free text", () => {
    const kept = redactResendEvent({ ...JSON.parse(BODY), data: { ...JSON.parse(BODY).data, headers: [{ name: "Authorization", value: "Bearer x" }], text: "isi" } });
    // The recipient is masked too: the message id already leads to it (QA #546 S4-4).
    expect(kept).toMatchObject({ type: "email.bounced", data: { email_id: "em_1", to: ["[disembunyikan]"], subject: "[disembunyikan]", bounce: { type: "Permanent", message: "[disembunyikan]" } } });
    expect(JSON.stringify(kept)).not.toContain("rani@contoh.test");
    expect(JSON.stringify(kept)).not.toContain("Bearer");
    expect(JSON.stringify(kept)).not.toContain("isi");
  });
});
