import { describe, expect, it } from "vitest";
import { integrations, products, siteCopy } from "@/lib/marketing/content";
import {
  cleanDemoRequest,
  demoRequestText,
  DEFAULT_SALES_WHATSAPP,
  formatWhatsApp,
  isDemoRequestComplete,
  mailtoLink,
  readSalesContact,
  whatsappLink,
  type DemoRequest,
} from "@/lib/marketing/demo-request";
import { isProductSlug, pathFor, PRODUCT_SLUGS } from "@/lib/marketing/routes";

const request: DemoRequest = {
  name: "  Rina  ",
  restaurant: "Warung Contoh",
  city: "Jakarta",
  outlets: "2 sampai 5",
  interests: ["Servana Order", "Servana CRM"],
  pos: "",
  message: "Mau pesan dari meja & bayar di kasir?",
};

const labels = {
  intro: "Halo Servana, saya ingin menjadwalkan demo.",
  name: "Nama Anda",
  restaurant: "Nama restoran",
  city: "Kota",
  outlets: "Jumlah toko",
  interest: "Produk yang ingin dilihat",
  pos: "POS",
  message: "Catatan",
};

describe("sales contact", () => {
  it("keeps a WhatsApp number as international digits and drops unusable values", () => {
    expect(readSalesContact({ SERVANA_SALES_WHATSAPP: "+62 812-3456-7890", SERVANA_SALES_EMAIL: " halo@servana.test " })).toEqual({
      whatsapp: "6281234567890",
      email: "halo@servana.test",
    });
    expect(readSalesContact({ SERVANA_SALES_WHATSAPP: "0812", SERVANA_SALES_EMAIL: "not-an-email" })).toEqual({ whatsapp: null, email: null });
  });

  it("falls back to Servana's sales WhatsApp when none is set", () => {
    expect(readSalesContact({})).toEqual({ whatsapp: DEFAULT_SALES_WHATSAPP, email: null });
    expect(DEFAULT_SALES_WHATSAPP).toBe("6287832132821");
    expect(formatWhatsApp(DEFAULT_SALES_WHATSAPP)).toBe("+62 878-3213-2821");
  });
});

describe("demo request", () => {
  it("needs only a name and restaurant", () => {
    expect(isDemoRequestComplete(cleanDemoRequest(request))).toBe(true);
    expect(isDemoRequestComplete(cleanDemoRequest({ ...request, city: "", outlets: "" }))).toBe(true);
    expect(isDemoRequestComplete(cleanDemoRequest({ ...request, restaurant: "   " }))).toBe(false);
  });

  it("writes one line per filled field and skips empty ones", () => {
    const text = demoRequestText(cleanDemoRequest(request), labels);
    expect(text.split("\n")).toEqual([
      labels.intro,
      "",
      "Nama Anda: Rina",
      "Nama restoran: Warung Contoh",
      "Kota: Jakarta",
      "Jumlah toko: 2 sampai 5",
      "Produk yang ingin dilihat: Servana Order, Servana CRM",
      "Catatan: Mau pesan dari meja & bayar di kasir?",
    ]);
  });

  it("caps long fields", () => {
    const cleaned = cleanDemoRequest({ ...request, restaurant: "x".repeat(500), message: "y".repeat(5000) });
    expect(cleaned.restaurant).toHaveLength(120);
    expect(cleaned.message).toHaveLength(1000);
  });

  it("encodes the text into WhatsApp and mail links", () => {
    const text = demoRequestText(cleanDemoRequest(request), labels);
    const wa = new URL(whatsappLink("6281234567890", text));
    expect(wa.origin + wa.pathname).toBe("https://wa.me/6281234567890");
    expect(wa.searchParams.get("text")).toBe(text);
    const mail = mailtoLink("halo@servana.test", "Demo Servana untuk Warung Contoh", text);
    expect(mail.startsWith("mailto:halo@servana.test?subject=Demo%20Servana%20untuk%20Warung%20Contoh&body=")).toBe(true);
    expect(decodeURIComponent(mail.split("&body=")[1])).toBe(text);
  });
});

describe("site routes and copy", () => {
  it("puts Indonesian at the root and English under /en", () => {
    expect(pathFor("id", { kind: "home" })).toBe("/");
    expect(pathFor("en", { kind: "home" })).toBe("/en");
    expect(pathFor("id", { kind: "product", slug: "crm" })).toBe("/produk/crm");
    expect(pathFor("en", { kind: "product", slug: "crm" })).toBe("/en/products/crm");
    expect(isProductSlug("kiosk")).toBe(true);
    expect(isProductSlug("pos")).toBe(false);
  });

  it("has every product and integration in both languages", () => {
    for (const slug of PRODUCT_SLUGS) {
      const id = products.id[slug];
      const en = products.en[slug];
      expect(id.name).toBe(en.name);
      expect(id.status).toBe(en.status);
      expect(id.features.length).toBe(en.features.length);
      expect(id.sales.length).toBe(en.sales.length);
    }
    for (const integration of integrations) {
      expect(integration.detail.id).not.toBe("");
      expect(integration.detail.en).not.toBe("");
    }
    expect(siteCopy.id.home.journey.length).toBe(siteCopy.en.home.journey.length);
    expect(siteCopy.id.home.faq.length).toBe(siteCopy.en.home.faq.length);
  });

  it("marks Servana Kiosk as coming soon, since it is not built yet", () => {
    expect(products.id.kiosk.status).toBe("soon");
  });
});
