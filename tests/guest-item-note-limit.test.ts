import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { GUEST_ITEM_NOTE_MAX } from "@/lib/ordering/guest-order";

vi.mock("server-only", () => ({}));

const { GUEST_LIMITS, GuestOrderError, parseGuestQuoteInput } = await import("@/server/order/place");

/*
 * The note on one dish (#367). The guest screen allowed 200 characters while the server refused more
 * than 140, so a long note was refused only at checkout. Both now read one constant.
 */

const quote = (note: string) =>
  parseGuestQuoteInput({ channel: "takeaway", items: [{ dishId: randomUUID(), qty: 1, note }] });

describe("the item note limit", () => {
  it("is one number, 140, for the guest screen and the server check", () => {
    expect(GUEST_ITEM_NOTE_MAX).toBe(140);
    expect(GUEST_LIMITS.note).toBe(GUEST_ITEM_NOTE_MAX);
  });

  it("takes a note of exactly the limit and refuses one character more", () => {
    expect(quote("a".repeat(GUEST_ITEM_NOTE_MAX)).items[0].note).toHaveLength(GUEST_ITEM_NOTE_MAX);
    expect(() => quote("a".repeat(GUEST_ITEM_NOTE_MAX + 1))).toThrow(GuestOrderError);
    expect(() => quote("a".repeat(GUEST_ITEM_NOTE_MAX + 1))).toThrow(/maksimal 140 karakter/);
  });
});
