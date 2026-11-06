import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getOrderingCopy, VOUCHER_REFUSAL_CODES } from "@/lib/ordering/copy";

vi.mock("@/components/ordering/OrderProvider", () => ({ useUiVersion: () => "classic" as const, useOrder: () => ({}) }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => {} }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => {} }));

const { VoucherRefusal } = await import("@/components/ordering/CheckoutExperience");
const copy = getOrderingCopy("id");

/*
 * Reachable only when the programme's switch is off: with it on and no sender, loyaltyView sets
 * `available` false and checkout shows no voucher section at all (src/server/order/loyalty.ts).
 *
 * A voucher refused at checkout (ADR-064, ADR-067). A voucher needs a number verified by WhatsApp code:
 * with a sender the guest gets "Verifikasi nomor", which opens the sheet that sends the code. Without
 * one (WhatsApp not set up) the guest reads one voucher sentence, never the server's "verify with a code"
 * next to a sentence saying there is no code, and no button into a sheet that cannot send one (#395 review).
 */

const SERVER_MESSAGE = "Verifikasi nomor HP dengan kode WhatsApp dulu untuk memakai voucher ini.";
const render = (error: { code: string; message: string } | null, verificationAvailable: boolean, locale: "id" | "en" = "id") =>
  renderToStaticMarkup(createElement(VoucherRefusal, { copy: getOrderingCopy(locale), locale, error, verificationAvailable, onVerify: () => {} }));

const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
const alerts = (html: string) =>
  [...html.matchAll(/<p class="checkout-alert" role="alert">([\s\S]*?)<\/p>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").trim());

describe("a voucher refused at checkout", () => {
  it("without a WhatsApp sender: one sentence about the voucher, and no way into a sheet that cannot send a code", () => {
    const html = render({ code: "verification_required", message: SERVER_MESSAGE }, false);
    expect(copy.loyalty.voucherNeedsVerification).toBe("Voucher butuh nomor yang sudah diverifikasi. Verifikasi belum aktif di cabang ini.");
    expect(alerts(html)).toEqual([copy.loyalty.voucherNeedsVerification]);
    expect(html).not.toContain(SERVER_MESSAGE);
    expect(html).not.toContain(copy.loyalty.spendUnavailable);
    expect(buttons(html)).toEqual([]);
    // The same in English.
    const en = getOrderingCopy("en");
    expect(alerts(render({ code: "verification_required", message: SERVER_MESSAGE }, false, "en"))).toEqual([en.loyalty.voucherNeedsVerification]);
  });

  it("with a WhatsApp sender: the server's sentence and the button that opens the sheet", () => {
    const html = render({ code: "verification_required", message: SERVER_MESSAGE }, true);
    expect(alerts(html)).toEqual([SERVER_MESSAGE]);
    expect(buttons(html)).toEqual([copy.loyalty.verifyForVoucher]);
  });

  it("in English: the reason for each refusal the server names, and the general sentence for one it does not (#424 review)", async () => {
    const en = getOrderingCopy("en");
    const reason = (code: string) => alerts(render({ code, message: "Pesan server dalam bahasa Indonesia." }, true, "en"))[0];
    expect(reason("min_spend")).toBe(en.voucherReasons.min_spend);
    expect(reason("expired")).toBe(en.voucherReasons.expired);
    expect(reason("per_customer")).toBe(en.voucherReasons.per_customer);
    expect(reason("verification_required")).toBe(en.voucherReasons.verification_required);
    expect(reason("something_new")).toBe(en.orderError.voucher_unavailable);
    // Every refusal code the server can send has an English sentence, and none says the Indonesian one.
    for (const code of VOUCHER_REFUSAL_CODES) {
      expect(en.voucherReasons[code], code).toBeTruthy();
      expect(reason(code)).not.toContain("Pesan server");
    }
    // The list holds every code the server refuses a voucher with, so a new one gets its English sentence.
    const sources = await Promise.all(["src/server/crm/vouchers.ts", "src/server/order/place.ts"].map((file) => readFile(path.join(process.cwd(), file), "utf8")));
    const serverCodes = new Set(sources.flatMap((source) => [...source.matchAll(/ok: false,[\s\S]{0,200}?code: "(\w+)"/g)].map((m) => m[1])));
    expect([...serverCodes].filter((code) => !(VOUCHER_REFUSAL_CODES as readonly string[]).includes(code))).toEqual([]);
    expect(serverCodes.has("min_spend")).toBe(true);
    // In Indonesian the server's own sentence stays, since it can carry amounts such as the minimum spend.
    expect(alerts(render({ code: "min_spend", message: "Minimal belanja Rp50.000 untuk voucher ini." }, true))).toEqual(["Minimal belanja Rp50.000 untuk voucher ini."]);
  });

  it("any other refusal: the server's sentence alone, whether or not codes can be sent", () => {
    for (const verificationAvailable of [true, false]) {
      const html = render({ code: "min_spend", message: "Minimal belanja Rp50.000 untuk voucher ini." }, verificationAvailable);
      expect(alerts(html)).toEqual(["Minimal belanja Rp50.000 untuk voucher ini."]);
      expect(buttons(html)).toEqual([]);
    }
    expect(render(null, false)).toBe("");
  });
});
