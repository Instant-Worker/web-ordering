import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GuestPhone, previewNotes, type PreviewScreen } from "@/components/admin/StorePreview";
import { brandCssVars, brandPalette, displayFontVar } from "@/lib/brand/palette";
import type { Locale } from "@/lib/ordering/copy";
import { guestPreview, type PreviewView, type StoreDraft } from "@/lib/stores/guest-preview";

const palette = brandPalette({ primary: "#b44e2b", secondary: "#211c18", accent: "#d89245" });

/** Nostro's look as getGuestLook returns it, and its Kemang store. */
const setup = {
  merchantId: "6b1f9a52-1c4e-4b8e-9d65-0f2d6c1a7e01",
  merchantSlug: "nostro-cafe",
  storeId: "1d7c5a40-5b2b-4f0e-8a3e-2f9b6d4c8e11",
  storeCode: "KMG",
  coverUrl: null,
  look: {
    name: "Nostro",
    theme: { primary: palette.primaryText, primaryStrong: palette.primaryStrong, accent: palette.accent, canvas: "#f6f1e9", surface: "#fffdf8", ink: "#2b241f", mutedInk: "#6f655d" },
    brand: {
      tagline: "Kopi dan pasta",
      logoUrl: null,
      markUrl: null,
      displayFont: "warm" as const,
      salutation: "Kak",
      instagram: null,
      tiktok: null,
      whatsapp: null,
      websiteUrl: null,
      mapsUrl: null,
      cssVars: { ...brandCssVars(palette), ...displayFontVar("warm") },
    },
  },
};

function kemang(): StoreDraft {
  return {
    storeName: "Nostro Kemang",
    storeActive: true,
    webOrderingMode: "order",
    channels: {
      dine_in: { isEnabled: true, paymentTiming: "pay_per_order", dineInMode: "table_qr", minOrderAmount: 0 },
      takeaway: { isEnabled: true, paymentTiming: "pay_per_order", dineInMode: null, minOrderAmount: 0 },
    },
  };
}

function render(draft: StoreDraft, view: PreviewView, screen: PreviewScreen = "menu", locale: Locale = "id") {
  return renderToStaticMarkup(
    createElement(GuestPhone, {
      model: guestPreview(draft, view),
      setup,
      screen,
      locale,
      onLocaleChange: () => {},
      onServiceModeChange: () => {},
    }),
  );
}

const atTable: PreviewView = { entry: "table", status: "open" };

describe("GuestPhone", () => {
  it("shows the brand name, the store name, the greeting and the brand colours", () => {
    const html = render({ ...kemang(), storeName: "Nostro Senopati" }, atTable);
    expect(html).toContain("<h1>Nostro</h1>");
    expect(html).toContain("Nostro Senopati");
    expect(html).toContain("Kopi dan pasta");
    expect(html).toContain("Halo, Kak! Mau pesan apa hari ini?");
    expect(html).toContain(`--brand-primary:${palette.primary}`);
    expect(html).toContain("--font-display:var(--font-brand-warm)");
  });

  it("names the service mode the link offers", () => {
    expect(render(kemang(), atTable)).toContain("Makan di sini");
    expect(render(kemang(), { entry: "link", status: "open" })).toContain("Bawa pulang");
  });

  it("shows no notice while guests can order", () => {
    expect(render(kemang(), atTable)).not.toContain("store-notice");
  });

  it("shows Order's own notice for a pause, a closed day, closing time and the e-menu", () => {
    expect(render(kemang(), { ...atTable, status: "paused" })).toContain("Pesanan online sedang dijeda");
    expect(render(kemang(), { ...atTable, status: "closed_day" })).toContain("Cabang tutup hari ini");
    expect(render(kemang(), { ...atTable, status: "outside_hours" })).toContain("Cabang sedang tutup");
    expect(render({ ...kemang(), webOrderingMode: "view_only" }, atTable)).toContain("Menu untuk dilihat");
  });

  it("reads checkout the way each pay mode reads on Order", () => {
    const draft = kemang();
    expect(render(draft, atTable, "checkout")).toContain("Pilih cara bayar");
    expect(render(draft, atTable, "checkout")).toContain("Bayar …");
    draft.channels.dine_in.paymentTiming = "pay_at_counter";
    const counter = render(draft, atTable, "checkout");
    expect(counter).toContain("Bayar di kasir");
    expect(counter).toContain("Kirim pesanan");
    draft.channels.dine_in.paymentTiming = "open_bill";
    expect(render(draft, atTable, "checkout")).toContain("Masuk tagihan meja");
  });

  it("stays on the menu when guests cannot order on the link", () => {
    const draft = kemang();
    draft.channels.takeaway.isEnabled = false;
    const html = render(draft, { entry: "link", status: "open" }, "checkout");
    expect(html).toContain("Menu untuk dilihat");
    expect(html).not.toContain("payment-dock");
  });

  it("switches to English with the guest's language toggle", () => {
    const html = render(kemang(), { ...atTable, status: "paused" }, "menu", "en");
    expect(html).toContain("Online orders are paused");
  });

  it("dims the phone for an inactive store", () => {
    expect(render({ ...kemang(), storeActive: false }, atTable)).toContain("Toko nonaktif");
  });

  it("draws placeholders, never a dish or a price", () => {
    const html = render(kemang(), atTable);
    expect(html).toContain("studio-guest-dishes");
    expect(html).not.toMatch(/Rp\s?\d/);
  });
});

describe("previewNotes", () => {
  it("says a minimum order is refused, with the rupiah amount", () => {
    const draft = kemang();
    draft.channels.dine_in.minOrderAmount = 50_000;
    expect(previewNotes(guestPreview(draft, atTable)).join(" ")).toMatch(/di bawah Rp\s?50\.000 ditolak/);
  });

  it("asks for a readable minimum order", () => {
    const draft = kemang();
    draft.channels.dine_in.minOrderAmount = null;
    expect(previewNotes(guestPreview(draft, atTable))).toContain("Minimal pesanan belum terbaca. Isi angka rupiah tanpa koma.");
  });

  it("explains a link that falls back to the store link", () => {
    const draft = kemang();
    draft.channels.dine_in.isEnabled = false;
    expect(previewNotes(guestPreview(draft, atTable))[0]).toBe("QR meja tidak bisa dipakai karena cara pesannya mati. Tamu dibawa ke link toko.");
  });

  it("explains why a counter-mode store has no table QR", () => {
    const draft = kemang();
    draft.channels.dine_in.dineInMode = "counter";
    expect(previewNotes(guestPreview(draft, atTable))[0]).toBe(
      "Toko ini menerima makan di tempat lewat QR di kasir, jadi tidak ada QR meja. Tamu dibawa ke link toko.",
    );
  });

  it("warns about a combination the save path refuses instead of drawing it", () => {
    const draft = kemang();
    draft.channels.takeaway.paymentTiming = "open_bill";
    const model = guestPreview(draft, { entry: "takeaway", status: "open" });
    expect(previewNotes(model)[0]).toBe("Bawa pulang tidak bisa disimpan seperti ini: Open bill hanya untuk makan di tempat. Preview tidak menampilkan cara bayarnya.");
    expect(render(draft, { entry: "takeaway", status: "open" }, "checkout")).not.toContain("payment-dock");
  });

  it("keeps checkout's pay mode on the phone while ordering is paused", () => {
    const html = render(kemang(), { ...atTable, status: "paused" }, "checkout");
    expect(html).toContain("Pilih cara bayar");
    expect(html).toContain("Pesanan online sedang dijeda");
    expect(html).toContain('data-disabled="true"');
  });

  it("offers the gateway only when it would open the link, as the banner does (review 5567253271)", () => {
    const perOrder = previewNotes(guestPreview(kemang(), { ...atTable, gatewayOn: false, tillOn: false }));
    expect(perOrder).toContain("Tamu belum bisa memesan: belum ada cara bayar yang aktif. Nyalakan Tunai, atau sambungkan Akun Midtrans di Pembayaran.");
    const draft = kemang();
    draft.channels.dine_in.paymentTiming = "pay_at_counter";
    draft.channels.takeaway.paymentTiming = "pay_at_counter";
    const atTill = previewNotes(guestPreview(draft, { ...atTable, gatewayOn: true, tillOn: false }));
    expect(atTill).toContain("Tamu belum bisa memesan: belum ada cara bayar yang aktif. Nyalakan Tunai atau EDC di Pembayaran.");
    expect(atTill.join(" ")).not.toContain("payment gateway");
  });

  it("says nothing extra for an ordinary table QR", () => {
    expect(previewNotes(guestPreview(kemang(), atTable))).toEqual([]);
  });
});
