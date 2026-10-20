import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChannelCard } from "@/components/admin/ChannelCard";
import { PaymentFallbackBanner, PayPerOrderFallbackNote, SANDBOX_FALLBACK_SENTENCE, fallbackText } from "@/components/admin/PaymentFallbackBanner";
import { checkoutMode } from "@/lib/ordering/checkout-mode";
import { demoPrefix } from "@/lib/ordering/demo-payment";

const gateway = { provider: "midtrans" as const, clientKey: "SB-Mid-client-x", scriptUrl: "https://app.sandbox.midtrans.com/snap/snap.js" };

describe("which checkout a guest sees (#162)", () => {
  it("sends counter, bill and connected online orders to the server", () => {
    expect(checkoutMode({ guestPayment: { TAKEAWAY: "counter" } }, "TAKEAWAY", "production")).toEqual({ kind: "server", payment: "counter" });
    expect(checkoutMode({ guestPayment: { DINE_IN: "bill" } }, "DINE_IN", "production")).toEqual({ kind: "server", payment: "bill" });
    expect(checkoutMode({ guestPayment: { TAKEAWAY: "online" }, onlinePayment: gateway }, "TAKEAWAY", "production")).toEqual({ kind: "server", payment: "online" });
  });

  it("sends a real store paid online without a gateway to the counter, never to the demo, in any environment (ADR-034)", () => {
    for (const env of ["production", "development", undefined]) {
      expect(checkoutMode({ guestPayment: { TAKEAWAY: "online" } }, "TAKEAWAY", env)).toEqual({ kind: "server", payment: "counter" });
    }
  });

  it("keeps the demo for the fixture menu only outside production", () => {
    expect(checkoutMode({}, "TAKEAWAY", "development")).toEqual({ kind: "demo" });
    expect(checkoutMode({}, "TAKEAWAY", "production")).toEqual({ kind: "unavailable" });
  });

  it("numbers a demo order with the merchant's own prefix", () => {
    expect(demoPrefix("kedai-qa-satu")).toBe("KEDAI");
    expect(demoPrefix("nostro-cafe")).toBe("NOSTR");
    expect(demoPrefix("---")).toBe("DEMO");
  });
});

describe("Studio's pay-at-counter banner (ADR-034)", () => {
  const TEBET = "Nostro Cafe Tebet";
  const both = [
    { storeName: TEBET, channel: "dine_in" as const, dineInMode: "table_qr" },
    { storeName: TEBET, channel: "takeaway" as const, dineInMode: null },
  ];
  const counter = { state: "counter" as const, reason: "none" as const, all: true, channels: both, gatewayHelps: true };

  it("says guests pay at the counter for now and links to connecting payment", () => {
    const html = renderToStaticMarkup(createElement(PaymentFallbackBanner, { slug: "kedai-qa-satu", fallback: counter }));
    expect(html).toContain("Pembayaran online belum tersambung. Pesanan tamu sementara dibayar di kasir.");
    expect(html).toContain('href="/admin/m/kedai-qa-satu/payments#judul-midtrans"');
    expect(html).toContain(">Sambungkan QRIS<");
    expect(html).toContain('role="note"');
  });

  it("says the account is still in test mode when sandbox keys are saved, with the same link (review of #338)", () => {
    const html = renderToStaticMarkup(createElement(PaymentFallbackBanner, { slug: "kedai-qa-satu", fallback: { ...counter, reason: "sandbox" } }));
    expect(html).toContain("Akun Midtrans masih mode uji coba. Tamu membayar di kasir sampai kunci production disimpan.");
    expect(html).not.toContain("belum tersambung");
    expect(html).toContain('href="/admin/m/kedai-qa-satu/payments#judul-midtrans"');
  });

  it("names the QRs in the owner's words when only some fall back, not all guest orders (review 5566073407 of #201)", () => {
    const one = { ...counter, all: false, channels: [both[0]] };
    expect(fallbackText(one)).toBe("Pembayaran online belum tersambung. Pesanan tamu dari QR meja sementara dibayar di kasir.");
    // Dine in from the counter QR is "QR di kasir", as the store page calls it (PM, 19 Okt 2026).
    expect(fallbackText({ ...one, channels: [{ ...both[0], dineInMode: "counter" }] })).toBe("Pembayaran online belum tersambung. Pesanan tamu dari QR di kasir sementara dibayar di kasir.");
    // One verb, one phrase (review 5566249844 of #201).
    expect(fallbackText({ ...one, reason: "sandbox" })).toBe("Akun Midtrans masih mode uji coba, jadi pesanan tamu dari QR meja dibayar di kasir sampai kunci production disimpan.");
    const twoStores = { ...counter, all: false, channels: [both[1], { storeName: "Nostro Kemang", channel: "dine_in" as const, dineInMode: "table_qr" }] };
    expect(fallbackText(twoStores)).toBe(
      "Pembayaran online belum tersambung. Pesanan tamu dari QR bawa pulang di Nostro Cafe Tebet dan QR meja di Nostro Kemang sementara dibayar di kasir.",
    );
    // Never an internal code (PM, 19 Okt 2026).
    for (const text of [fallbackText(one), fallbackText(twoStores)]) expect(text).not.toMatch(/dine_in|takeaway|table_qr|pay_/);
  });

  it("says QR orders cannot come in while no way to pay is on, and opens Pembayaran (#201, PM 19 Okt 2026)", () => {
    const blocked = { ...counter, state: "blocked" as const };
    const html = renderToStaticMarkup(createElement(PaymentFallbackBanner, { slug: "kedai-qa-satu", fallback: blocked }));
    expect(html).toContain("Pesanan dari QR belum bisa masuk karena belum ada cara bayar yang aktif. Nyalakan Tunai, atau sambungkan Akun Midtrans di Pembayaran.");
    expect(html).toContain('href="/admin/m/kedai-qa-satu/payments#judul-metode"');
    expect(html).toContain(">Buka Pembayaran<");
    expect(fallbackText({ ...blocked, all: false, channels: [both[1]] })).toBe(
      "Pesanan dari QR bawa pulang belum bisa masuk karena belum ada cara bayar yang aktif. Nyalakan Tunai, atau sambungkan Akun Midtrans di Pembayaran.",
    );
    // Channels set to "bayar di kasir" or open bill are not opened by a gateway (review 5566249844 of #201).
    expect(fallbackText({ ...blocked, gatewayHelps: false })).toBe("Pesanan dari QR belum bisa masuk karena belum ada cara bayar yang aktif. Nyalakan Tunai atau EDC di Pembayaran.");
  });
});

describe("The line under 'Bayar tiap pesan' while no gateway is on (ADR-034)", () => {
  it("says guests pay at the counter until QRIS is connected and links to the same place as the banner", () => {
    const html = renderToStaticMarkup(createElement(PayPerOrderFallbackNote, { slug: "kedai-qa-satu", id: "bayar-tiap-pesan-takeaway" }));
    expect(html).toContain("QRIS belum tersambung. Sampai tersambung, tamu membayar di kasir.");
    expect(html).toContain('href="/admin/m/kedai-qa-satu/payments#judul-midtrans"');
    expect(html).toContain(">Sambungkan QRIS<");
    expect(html).toContain('id="bayar-tiap-pesan-takeaway"');
  });

  it("says the account is still in test mode on sandbox keys, like the banner (review of #345)", () => {
    const html = renderToStaticMarkup(createElement(PayPerOrderFallbackNote, { slug: "kedai-qa-satu", id: "bayar-tiap-pesan-takeaway", reason: "sandbox" }));
    expect(html).toContain(SANDBOX_FALLBACK_SENTENCE);
    expect(html).not.toContain("belum tersambung");
    expect(html).toContain('href="/admin/m/kedai-qa-satu/payments#judul-midtrans"');
    expect(html).toContain('id="bayar-tiap-pesan-takeaway"');
  });

  // One sentence for the banner and the note, so a third surface cannot invent another (review 5566982248 of #349).
  it("says the sandbox fact in one sentence on the banner and the note", () => {
    expect(SANDBOX_FALLBACK_SENTENCE).toBe("Akun Midtrans masih mode uji coba. Tamu membayar di kasir sampai kunci production disimpan.");
    expect(fallbackText({ state: "counter", reason: "sandbox", all: true, channels: [], gatewayHelps: true })).toBe(SANDBOX_FALLBACK_SENTENCE);
  });

  // The joint the #345 finding was about: the store page's channel card hands the reason to the note.
  it("passes the sandbox reason from the channel card to the note under 'Bayar tiap pesan' (review 5566982248 of #349)", () => {
    const config = {
      channel: "takeaway" as const,
      isEnabled: true,
      paymentTiming: "pay_per_order" as const,
      dineInMode: null,
      minOrderAmount: 0,
      callWaiter: false,
      requestBill: false,
      formTemplateId: null,
      preorder: null,
    };
    const card = (fallbackReason: "none" | "sandbox", gatewayOn = false) =>
      renderToStaticMarkup(
        createElement(ChannelCard, { action: async () => ({}), slug: "kedai-qa-satu", storeId: "s1", config, canWrite: true, templates: [], gatewayOn, fallbackReason }),
      );
    expect(card("sandbox")).toContain(SANDBOX_FALLBACK_SENTENCE);
    expect(card("sandbox")).not.toContain("belum tersambung");
    expect(card("none")).toContain("QRIS belum tersambung.");
    expect(card("sandbox", true)).not.toContain("mode uji coba");
  });
});
