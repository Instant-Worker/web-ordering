import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { fetchWinState, playWin, WIN_ERROR_CODES, winErrorText, type GuestWinDraw } from "@/lib/ordering/win-campaign";

vi.mock("@/components/ordering/OrderProvider", () => ({
  useOrder: () => ({ tenant: { slug: "nostro" }, copy: getOrderingCopy("id"), locale: "id" }),
}));

const { ScratchFace } = await import("@/components/ordering/WinCampaignCard");

const ORDER = "4f7e2a10-8c3b-4d6e-9a1f-2b3c4d5e6f70";
const CAMPAIGN = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

const voucherWin: GuestWinDraw = {
  campaignId: CAMPAIGN,
  campaignName: "Gosok & Menang",
  kind: "scratch",
  prize: { type: "voucher", name: "Potongan Rp15.000" },
  outcome: "won",
  prizeStatus: "awarded",
  voucherCode: "KX7P-Q2RM",
  voucherExpiresAt: "2026-10-20T04:00:00.000Z",
};

const face = (draw: GuestWinDraw | null, phase: "covered" | "revealing" | "leaving" | "revealed") =>
  renderToStaticMarkup(createElement(ScratchFace, { draw, phase, orderId: ORDER, onClaimed: () => {} }));

describe("the scratch card keeps its result out of the page until it is uncovered", () => {
  it("has no outcome or voucher code under the cover, even once the server has drawn", () => {
    for (const phase of ["covered", "revealing"] as const) {
      const html = face(voucherWin, phase);
      expect(html).not.toContain("KX7P-Q2RM");
      expect(html).not.toContain(getOrderingCopy("id").win.wonTitle);
    }
  });

  it("shows the result as the cover leaves", () => {
    expect(face(voucherWin, "leaving")).toContain("KX7P-Q2RM");
    expect(face(voucherWin, "revealed")).toContain(getOrderingCopy("id").win.wonTitle);
  });

  it("says where each kind of prize went", () => {
    const copy = getOrderingCopy("id").win;
    expect(face(voucherWin, "revealed")).toContain(copy.savedToPhone);
    const points = face({ ...voucherWin, prize: { type: "points", points: 40 }, voucherCode: null, voucherExpiresAt: null }, "revealed");
    expect(points).toContain(copy.pointsCredited);
    expect(points).not.toContain(copy.savedToPhone);
  });
});

describe("guest error copy", () => {
  it("has a message for every code in both languages, and falls back for an unknown one", () => {
    for (const locale of ["id", "en"] as const) {
      const errors = getOrderingCopy(locale).win.errors;
      for (const code of WIN_ERROR_CODES) expect(errors[code]).toMatch(/\S/);
      expect(winErrorText(errors, "invalid")).toBe(errors.invalid);
      expect(winErrorText(errors, "not_found")).toBe(errors.not_found);
      expect(winErrorText(errors, "something_new")).toBe(errors.other);
      expect(winErrorText(errors, "toString")).toBe(errors.other);
    }
  });
});

describe("the card's requests", () => {
  afterEach(() => vi.unstubAllGlobals());
  const respond = (status: number, body: unknown = {}) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

  it("tells a failed load (worth asking again) from an answer that there is nothing to show", async () => {
    respond(200, { offer: null, draw: null });
    expect(await fetchWinState("nostro", ORDER)).toEqual({ kind: "state", state: { offer: null, draw: null } });
    respond(404);
    expect(await fetchWinState("nostro", ORDER)).toEqual({ kind: "none" });
    respond(422);
    expect(await fetchWinState("nostro", ORDER)).toEqual({ kind: "none" });
    respond(500);
    expect(await fetchWinState("nostro", ORDER)).toEqual({ kind: "failed" });
    respond(429);
    expect(await fetchWinState("nostro", ORDER)).toEqual({ kind: "failed" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    expect(await fetchWinState("nostro", ORDER)).toEqual({ kind: "failed" });
  });

  it("names the offered campaign when it plays", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ draw: voucherWin }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await playWin("nostro", ORDER, CAMPAIGN)).toEqual({ ok: true, draw: voucherWin });
    const init = fetchMock.mock.calls[0][1]!;
    expect(JSON.parse(init.body as string)).toEqual({ action: "draw", campaignId: CAMPAIGN });
  });
});

describe("a guest whose number was erased reads why (#754)", () => {
  it("has its own claim error code with copy in both languages, not the 'wrong number' sentence", () => {
    expect(WIN_ERROR_CODES).toContain("number_erased");
    for (const locale of ["id", "en"] as const) {
      const errors = getOrderingCopy(locale).win.errors;
      expect(winErrorText(errors, "number_erased")).not.toBe(errors.invalid_contact);
      expect(winErrorText(errors, "number_erased")).toMatch(locale === "id" ? /sudah dihapus/ : /removed/);
    }
  });

  it("is thrown by the claim for an erased number and read by checkout for a voucher", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/server/crm/win-campaigns.ts", "utf8")).toMatch(/ERASED_NUMBER_MESSAGE, "number_erased"/);
    expect(readFileSync("src/components/ordering/CheckoutExperience.tsx", "utf8")).toMatch(/details\?\.reason === "number_erased"/);
    expect(getOrderingCopy("en").orderError.voucher_number_erased).toMatch(/removed/);
  });
});
