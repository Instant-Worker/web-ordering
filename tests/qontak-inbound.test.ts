import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { MASKED, parseQontakInbound, qontakWebhookSecret, redactQontakInbound, verifyQontakWebhookToken } from "@/server/crm/providers/qontak-inbound";
import { activationByReply, activationText, parseActivation } from "@/server/owner-summary/activation";

const SECRET = "whk-0123456789abcdef0123456789";
const CHANNEL = "11111111-2222-4333-8444-555555555555";

/** The shape ADR-065 assumes for one Qontak inbound text (not confirmed against a real account). */
const inbound = (over: Record<string, unknown> = {}, room: Record<string, unknown> = {}) => ({
  id: "msg-001",
  type: "text",
  text: "AKTIFKAN RINGKASAN",
  participant_type: "customer",
  room: { id: "room-1", channel: "wa", channel_integration_id: CHANNEL, account_uniq_id: "6281234567890", ...room },
  ...over,
});

describe("Qontak inbound webhook adapter (ADR-065, #330)", () => {
  it("accepts only the configured secret, compared whole", () => {
    const env = { QONTAK_WEBHOOK_SECRET: SECRET };
    expect(verifyQontakWebhookToken(env, SECRET)).toBe(true);
    expect(verifyQontakWebhookToken(env, `${SECRET}x`)).toBe(false);
    expect(verifyQontakWebhookToken(env, SECRET.slice(0, -1))).toBe(false);
    expect(verifyQontakWebhookToken(env, null)).toBe(false);
    // No secret, or one short enough to guess: the webhook stays closed.
    expect(verifyQontakWebhookToken({}, SECRET)).toBe(false);
    expect(qontakWebhookSecret({ QONTAK_WEBHOOK_SECRET: "short" })).toBeNull();
    expect(verifyQontakWebhookToken({ QONTAK_WEBHOOK_SECRET: "short" }, "short")).toBe(false);
  });

  it("reads the message from the assumed body, and nothing from anything else", () => {
    expect(parseQontakInbound(inbound())).toEqual({
      providerMessageId: "msg-001",
      fromPhone: "+6281234567890",
      text: "AKTIFKAN RINGKASAN",
      channelId: CHANNEL,
      fromCustomer: true,
    });
    expect(parseQontakInbound(inbound({ participant_type: "agent" }))?.fromCustomer).toBe(false);
    // Review of #347: the body shape is assumed, so a message that does not say it is from the customer
    // is not read as consent.
    expect(parseQontakInbound(inbound({ participant_type: undefined }))?.fromCustomer).toBe(false);
    expect(parseQontakInbound(inbound({ participant_type: "Customer " }))?.fromCustomer).toBe(false);
    expect(parseQontakInbound(inbound({ id: undefined }))).toBeNull();
    expect(parseQontakInbound(inbound({ text: 42 }))).toBeNull();
    expect(parseQontakInbound(inbound({}, { account_uniq_id: "not a phone" }))).toBeNull();
    expect(parseQontakInbound(inbound({}, { channel_integration_id: undefined }))).toBeNull();
    expect(parseQontakInbound(inbound({ room: "room-1" }))).toBeNull();
    expect(parseQontakInbound(null)).toBeNull();
    expect(parseQontakInbound([inbound()])).toBeNull();
  });

  it("stores the body without secrets, and masks what someone wrote unless it is the keyword", () => {
    const body = inbound({ text: "Halo, jam buka berapa?", token: SECRET, room: { ...inbound().room, last_message: { text: "rahasia saya" } }, sender: { api_key: "k", name: "Budi" } });
    const stored = redactQontakInbound(body, { keep: null }) as Record<string, unknown>;
    expect(JSON.stringify(stored)).not.toContain(SECRET);
    expect(JSON.stringify(stored)).not.toContain("Halo");
    expect(JSON.stringify(stored)).not.toContain("rahasia saya");
    expect(stored.text).toBe(MASKED);
    expect(stored).not.toHaveProperty("token");
    expect(stored.sender).toEqual({ name: "Budi" });
    expect((redactQontakInbound(inbound(), { keep: "text" }) as Record<string, unknown>).text).toBe("AKTIFKAN RINGKASAN");
  });

  it("keeps only the keyword's own field, and masks every other message in the same body (review of #347)", () => {
    const body = inbound({
      text: "AKTIFKAN RINGKASAN NOSTRO",
      caption: "lain",
      room: { ...inbound().room, last_message: { text: "tolong transfer ke rekening 1234567890 a/n Budi" } },
      messages: [{ body: "pesan lama" }],
    });
    const stored = redactQontakInbound(body, { keep: "text" }) as Record<string, unknown>;
    expect(stored.text).toBe("AKTIFKAN RINGKASAN NOSTRO");
    expect(stored.caption).toBe(MASKED);
    expect((stored.room as { last_message: { text: string } }).last_message.text).toBe(MASKED);
    expect(stored.messages).toEqual([{ body: MASKED }]);
    expect(JSON.stringify(stored)).not.toContain("1234567890 a/n");
    expect(JSON.stringify(stored)).not.toContain("pesan lama");
  });

  it("reads the keyword and the merchant slug as people type them, and nothing else", () => {
    expect(activationText("kopi-tiga")).toBe("AKTIFKAN RINGKASAN KOPI-TIGA");
    for (const text of ["AKTIFKAN RINGKASAN", "aktifkan ringkasan", "  Aktifkan   Ringkasan  ", "AKTIFKAN RINGKASAN!", "aktifkan ringkasan ."]) {
      expect(parseActivation(text)).toEqual({ slug: null });
    }
    for (const text of ["AKTIFKAN RINGKASAN NOSTRO", "aktifkan ringkasan nostro", "Aktifkan  Ringkasan  Nostro!"]) {
      expect(parseActivation(text)).toEqual({ slug: "nostro" });
    }
    expect(parseActivation(activationText("kopi-tiga"))).toEqual({ slug: "kopi-tiga" });
    for (const text of ["AKTIFKAN", "RINGKASAN", "jangan aktifkan ringkasan", "AKTIFKAN RINGKASAN TOKO SAYA", "AKTIFKAN RINGKASAN -nostro", "AKTIFKANRINGKASAN", ""]) {
      expect(parseActivation(text)).toBeNull();
    }
  });

  it("shows the share button only once a reply would be read", () => {
    const ready = { QONTAK_ACCESS_TOKEN: "t", QONTAK_CHANNEL_INTEGRATION_ID: CHANNEL, QONTAK_WEBHOOK_SECRET: SECRET, QONTAK_WHATSAPP_NUMBER: "0812-3456-7890" };
    expect(activationByReply(ready)).toBe(true);
    expect(activationByReply({ ...ready, QONTAK_WEBHOOK_SECRET: undefined })).toBe(false);
    expect(activationByReply({ ...ready, QONTAK_WHATSAPP_NUMBER: undefined })).toBe(false);
    expect(activationByReply({ ...ready, QONTAK_ACCESS_TOKEN: undefined })).toBe(false);
    // Meta's Cloud API has no inbound webhook here.
    expect(activationByReply({ ...ready, CRM_WHATSAPP_PROVIDER: "meta" })).toBe(false);
  });
});
