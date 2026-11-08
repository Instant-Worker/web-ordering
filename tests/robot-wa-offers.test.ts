import { describe, expect, it, vi } from "vitest";
import type { GuestItemInput } from "@/server/order/place";
import type { ShownOffer } from "@/server/robot/offer-service";
import { offerText, waOfferText } from "@/server/robot/offers";
import { waText } from "@/server/order/wa/texts";

vi.mock("server-only", () => ({}));
const { acceptsOffer, answerToOffer, applyWaOffer, cartLinesOf, pendingOfferOf, readPendingOffer } = await import("@/server/robot/wa-offers");

/* Kak Servi's offers in the WhatsApp order chat (ROB-05g, ADR-107): the pure parts. The conversation against PostgreSQL is tests/wa-order-offers.test.ts. */

const line = (dishId: string, over: Partial<GuestItemInput> = {}): GuestItemInput => ({ dishId, qty: 1, note: null, options: [], ...over });
const shown = (over: Partial<ShownOffer> = {}): ShownOffer => ({ offerId: "11111111-1111-4111-8111-111111111111", dishId: "tea", way: "complement", name: "Es Teh", priceRupiah: 10_000, text: "", reason: null, ...over });

describe("the words on WhatsApp", () => {
  const dish = { name: "Es Teh", price: 10_000 };

  it("ends a dish offer with the words that answer it, in each tone", () => {
    expect(waOfferText("santai", dish)).toBe("Sekalian Es Teh (Rp10.000), Kak? Balas *YA* kalau mau, atau *TIDAK*.");
    expect(waOfferText("formal", dish)).toBe("Apakah Anda ingin menambahkan Es Teh (Rp10.000)? Jika berkenan, balas *YA*. Jika tidak, balas *TIDAK*.");
    expect(waOfferText("english", dish)).toBe("Want to add Es Teh (Rp10.000)? Reply *YA* if you want it, or *TIDAK*.");
  });

  it("keeps the web chat's wording exactly as it was", () => {
    expect(offerText("santai", dish)).toBe("Sekalian Es Teh (Rp10.000), Kak? Kalau tidak, lanjut saja.");
    expect(offerText("formal", dish)).toBe("Apakah Anda ingin menambahkan Es Teh (Rp10.000)? Jika tidak, abaikan saja.");
    expect(offerText("english", dish)).toBe("Want to add Es Teh (Rp10.000)? If not, just carry on.");
    expect(offerText("santai", { ...dish, detail: { kind: "question" } })).toBe("Untuk berapa orang?");
  });

  it("asks nothing of the guest for the threshold nudge, and names a size step and a package with the saving or difference", () => {
    const nudge = { name: "", price: 5_000, detail: { kind: "threshold" as const, reward: "gratis es teh" } };
    expect(waOfferText("santai", nudge)).toBe("Tambah Rp5.000 lagi, dapat gratis es teh, Kak. Kalau tidak, lanjut saja.");
    expect(waOfferText("santai", { name: "Kopi", price: 5_000, detail: { kind: "upsize", groupId: "g", fromOptionId: "a", optionId: "b", optionName: "Besar", optionDishId: "d" } })).toBe(
      "Naik ke Besar untuk Kopi, Kak? Selisihnya Rp5.000 per item. Balas *YA* kalau mau, atau *TIDAK*.",
    );
    expect(waOfferText("santai", { name: "Paket", price: 5_000, detail: { kind: "bundle", componentDishIds: ["a", "b"], componentNames: ["Roti", "Teh"] } })).toBe("Ganti Roti dan Teh jadi Paket, Kak? Hemat Rp5.000. Balas *YA* kalau mau, atau *TIDAK*.");
  });

  it("introduces the assistant by its name in the greeting only when the name is given", () => {
    expect(waText("sapa", "santai", { branch: "Nostro Cafe Tebet" })).toBe("Halo Kak! Mau pesan dari Nostro Cafe Tebet ya. Diambil sendiri atau makan di tempat?");
    expect(waText("sapa", "santai", { branch: "Nostro Cafe Tebet", assistant: "Kak Servi" })).toBe("Halo Kak! Aku Kak Servi, asisten AI Nostro Cafe Tebet. Mau pesan ya? Diambil sendiri atau makan di tempat?");
    expect(waText("sapa", "formal", { branch: "Nostro Cafe Tebet", assistant: "Kak Servi" })).toBe("Selamat datang di Nostro Cafe Tebet. Saya Kak Servi, asisten AI yang membantu pesanan Anda. Pesanan akan diambil sendiri atau makan di tempat?");
    expect(waText("sapa", "english", { branch: "Nostro Cafe Tebet", assistant: "Kak Servi" })).toBe("Hi! I am Kak Servi, the AI assistant for Nostro Cafe Tebet. Pickup or dine-in?");
  });
});

describe("the answer to an offer", () => {
  it("reads YA and its plain forms as yes, whole message only", () => {
    for (const text of ["YA", "ya", " Ya! ", "iya", "iya kak", "mau", "boleh", "yes", "ya mau", "mau aja"]) expect(answerToOffer(text), text).toBe("yes");
    // "oke" after a summary means the order is right, not "add it"; a sentence is the reader's.
    for (const text of ["oke", "ok", "sip", "BENAR", "ya tambah satu lagi", "ya ganti pesanan", "mau pesan lagi"]) expect(acceptsOffer(text), text).toBe(false);
  });

  it("reads TIDAK and its plain forms as no, and leaves a note on a dish alone", () => {
    for (const text of ["TIDAK", "tidak", "tidak usah", "gak", "nggak", "itu saja", "cukup", "no"]) expect(answerToOffer(text), text).toBe("no");
    for (const text of ["tidak pakai gula", "BENAR", "GANTI", "1x Roti Bakar"]) expect(answerToOffer(text), text).toBeNull();
  });
});

describe("what waits for the answer", () => {
  it("keeps a dish, a size step and a package, and nothing for an offer that asks for nothing", () => {
    expect(pendingOfferOf(shown(), 4)).toEqual({ offerId: "11111111-1111-4111-8111-111111111111", version: 4, dishId: "tea", action: null });
    const upsize = { kind: "upsize" as const, groupId: "g", fromOptionId: "a", optionId: "b", optionName: "Besar" };
    expect(pendingOfferOf(shown({ way: "upsize", action: upsize }), 2)?.action).toEqual(upsize);
    expect(pendingOfferOf(shown({ way: "bundle", action: { kind: "bundle", componentDishIds: ["a", "b"] } }), 2)?.action).toEqual({ kind: "bundle", componentDishIds: ["a", "b"] });
    expect(pendingOfferOf(shown({ way: "threshold", dishId: null, action: { kind: "nudge" } }), 2)).toBeNull();
    expect(pendingOfferOf(shown({ way: "headcount", dishId: null, action: { kind: "question" } }), 2)).toBeNull();
  });

  it("reads back what it stored, and drops a row that is not that shape", () => {
    const stored = pendingOfferOf(shown({ way: "bundle", dishId: "pkg", action: { kind: "bundle", componentDishIds: ["a", "b"] } }), 7)!;
    expect(readPendingOffer(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    for (const bad of [null, "x", 5, {}, { offerId: "o", version: 1.5, dishId: "d" }, { offerId: "o", version: 1, dishId: null, action: null }, { offerId: "o", version: 1, dishId: "d", action: { kind: "bundle", componentDishIds: [] } }, { offerId: "o", version: 1, dishId: "d", action: { kind: "portion", addQuantity: 2 } }]) {
      expect(readPendingOffer(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("the change an offer makes to the draft", () => {
  const stored = (offer: Partial<ShownOffer>, version = 1) => pendingOfferOf(shown(offer), version)!;

  it("adds one plain portion of the dish", () => {
    expect(applyWaOffer([line("roti")], stored({ dishId: "tea" }))).toEqual([line("roti"), line("tea")]);
  });

  it("swaps the size option on the first line that holds it, with its price difference left to the quote", () => {
    const offer = stored({ way: "upsize", dishId: "kopi", action: { kind: "upsize", groupId: "g", fromOptionId: "reguler", optionId: "besar", optionName: "Besar" } });
    const lines = [line("roti"), line("kopi", { qty: 2, options: [{ optionId: "reguler", qty: 1, options: [] }] })];
    expect(applyWaOffer(lines, offer)).toEqual([line("roti"), line("kopi", { qty: 2, options: [{ optionId: "besar", qty: 1, options: [] }] })]);
    // The lines changed since the offer: nothing is applied.
    expect(applyWaOffer([line("kopi")], offer)).toBeNull();
  });

  it("takes one portion off each part and adds the package, dropping a line that reaches none", () => {
    const offer = stored({ way: "bundle", dishId: "pkg", action: { kind: "bundle", componentDishIds: ["roti", "tea"] } });
    expect(applyWaOffer([line("roti", { qty: 2 }), line("tea")], offer)).toEqual([line("roti"), line("pkg")]);
    // A part with a note or a choice is not a plain part.
    expect(applyWaOffer([line("roti", { note: "tanpa mentega" }), line("tea")], offer)).toBeNull();
    expect(applyWaOffer([line("roti")], offer)).toBeNull();
  });

  it("reads the draft's lines as the cart the engine knows, options at every level with their parents", () => {
    const lines = [line("kopi", { qty: 3, note: "panas", options: [{ optionId: "a", qty: 1, options: [{ optionId: "b", qty: 2, options: [] }] }] }), line("roti")];
    expect(cartLinesOf(lines)).toEqual([
      { dishId: "kopi", quantity: 3, noted: true, options: [{ id: "a", parents: [], qty: 1 }, { id: "b", parents: ["a"], qty: 2 }] },
      { dishId: "roti", quantity: 1, noted: false, options: [] },
    ]);
  });
});
