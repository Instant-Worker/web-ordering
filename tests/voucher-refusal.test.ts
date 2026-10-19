import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";

vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => ({}) }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => {} }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => {} }));

const { VoucherRefusal } = await import("@/components/ordering/CheckoutExperience");
const copy = getOrderingCopy("id");

/*
 * A voucher refused at checkout (ADR-064, ADR-067). A voucher needs a number verified by WhatsApp code:
 * with a sender the guest gets "Verifikasi nomor", which opens the sheet that sends the code. Without
 * one (Qontak not set up) the guest reads one voucher sentence, never the server's "verify with a code"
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

  it("any other refusal: the server's sentence alone, whether or not codes can be sent", () => {
    for (const verificationAvailable of [true, false]) {
      const html = render({ code: "min_spend", message: "Minimal belanja Rp50.000 untuk voucher ini." }, verificationAvailable);
      expect(alerts(html)).toEqual(["Minimal belanja Rp50.000 untuk voucher ini."]);
      expect(buttons(html)).toEqual([]);
    }
    expect(render(null, false)).toBe("");
  });
});
