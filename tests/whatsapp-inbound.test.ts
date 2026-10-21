import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { MASKED, redactWhatsAppInbound } from "@/server/crm/providers/whatsapp-inbound";
import { activationByReply, activationText, parseActivation } from "@/server/owner-summary/activation";

const SECRET = "whk-0123456789abcdef0123456789";

/** A body with message text at several depths, to check what the stored copy keeps. */
const inbound = (over: Record<string, unknown> = {}) => ({
  id: "msg-001",
  type: "text",
  text: "AKTIFKAN RINGKASAN",
  room: { id: "room-1", last_message: { text: "pesan lain" } },
  ...over,
});

describe("Inbound WhatsApp: stored body and activation keyword (ADR-065, ADR-073)", () => {
  it("stores the body without secrets, and masks what someone wrote unless it is the keyword", () => {
    const body = inbound({ text: "Halo, jam buka berapa?", token: SECRET, room: { ...inbound().room, last_message: { text: "rahasia saya" } }, sender: { api_key: "k", name: "Budi" } });
    const stored = redactWhatsAppInbound(body, { keep: null }) as Record<string, unknown>;
    expect(JSON.stringify(stored)).not.toContain(SECRET);
    expect(JSON.stringify(stored)).not.toContain("Halo");
    expect(JSON.stringify(stored)).not.toContain("rahasia saya");
    expect(stored.text).toBe(MASKED);
    expect(stored).not.toHaveProperty("token");
    expect(stored.sender).toEqual({ name: "Budi" });
    expect((redactWhatsAppInbound(inbound(), { keep: "text" }) as Record<string, unknown>).text).toBe("AKTIFKAN RINGKASAN");
  });

  it("keeps only the keyword's own field, and masks every other message in the same body (review of #347)", () => {
    const body = inbound({
      text: "AKTIFKAN RINGKASAN NOSTRO",
      caption: "lain",
      room: { ...inbound().room, last_message: { text: "tolong transfer ke rekening 1234567890 a/n Budi" } },
      messages: [{ body: "pesan lama" }],
    });
    const stored = redactWhatsAppInbound(body, { keep: "text" }) as Record<string, unknown>;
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
    const ready = { OPENWA_BASE_URL: "http://openwa:2785", OPENWA_API_KEY: "owa_test", OPENWA_SESSION_ID: "session-1", OPENWA_WEBHOOK_SECRET: SECRET, WHATSAPP_SENDER_NUMBER: "0812-3456-7890" };
    expect(activationByReply(ready)).toBe(true);
    expect(activationByReply({ ...ready, OPENWA_WEBHOOK_SECRET: undefined })).toBe(false);
    expect(activationByReply({ ...ready, WHATSAPP_SENDER_NUMBER: undefined })).toBe(false);
    expect(activationByReply({ ...ready, OPENWA_API_KEY: undefined })).toBe(false);
  });
});
