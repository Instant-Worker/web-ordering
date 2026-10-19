import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PaymentFallbackBanner, PayPerOrderFallbackNote } from "@/components/admin/PaymentFallbackBanner";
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
  it("says guests pay at the counter for now and links to connecting payment", () => {
    const html = renderToStaticMarkup(createElement(PaymentFallbackBanner, { slug: "kedai-qa-satu" }));
    expect(html).toContain("Pembayaran online belum tersambung. Pesanan tamu sementara dibayar di kasir.");
    expect(html).toContain('href="/admin/m/kedai-qa-satu/payments#judul-midtrans"');
    expect(html).toContain(">Sambungkan QRIS<");
    expect(html).toContain('role="note"');
  });

  it("says the account is still in test mode when sandbox keys are saved, with the same link (review of #338)", () => {
    const html = renderToStaticMarkup(createElement(PaymentFallbackBanner, { slug: "kedai-qa-satu", reason: "sandbox" }));
    expect(html).toContain("Akun Midtrans masih mode uji coba. Tamu membayar di kasir sampai kunci production disimpan.");
    expect(html).not.toContain("belum tersambung");
    expect(html).toContain('href="/admin/m/kedai-qa-satu/payments#judul-midtrans"');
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
    expect(html).toContain("Akun Midtrans masih mode uji coba. Sampai kunci production disimpan, tamu membayar di kasir.");
    expect(html).not.toContain("belum tersambung");
    expect(html).toContain('href="/admin/m/kedai-qa-satu/payments#judul-midtrans"');
    expect(html).toContain('id="bayar-tiap-pesan-takeaway"');
  });
});
