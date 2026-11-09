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
import { siteUrl } from "@/lib/marketing/site-url";
import { localIcons, strengthIcons, salesScenes, startScenes } from "@/components/marketing/HomePage";
import { SCENES } from "@/components/marketing/Illustrations";

/** Every string in a copy tree with its path, calling functions with a sample argument. */
function strings(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  if (typeof value === "function") return strings((value as (arg: string) => unknown)("Servana Order"), `${path}()`);
  if (Array.isArray(value)) return value.flatMap((item, i) => strings(item, `${path}[${i}]`));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, item]) => strings(item, path ? `${path}.${key}` : key));
  return [];
}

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

  it("has no empty text in either language, and the same shape in both", () => {
    for (const tree of [siteCopy, products]) {
      const id = strings(tree.id);
      const en = strings(tree.en);
      expect(en.map(([path]) => path)).toEqual(id.map(([path]) => path));
      for (const [path, value] of [...id, ...en]) expect(value.trim(), path).not.toBe("");
    }
    for (const [path, value] of strings(integrations)) expect(value.trim(), path).not.toBe("");
  });

  it("has an icon for every home page card and a sales line for every product card", () => {
    for (const locale of ["id", "en"] as const) {
      expect(siteCopy[locale].home.sales.length).toBeLessThanOrEqual(salesScenes.length);
      expect(siteCopy[locale].home.start.length).toBeLessThanOrEqual(startScenes.length);
      expect(siteCopy[locale].home.local.length).toBeLessThanOrEqual(localIcons.length);
      expect(siteCopy[locale].home.strengths.length).toBeLessThanOrEqual(strengthIcons.length);
      for (const slug of PRODUCT_SLUGS) expect(products[locale][slug].sales.length, slug).toBeGreaterThan(0);
    }
  });

  it("never shows the same line twice on the home page", () => {
    for (const locale of ["id", "en"] as const) {
      const copy = siteCopy[locale];
      const shown = [
        ...strings(copy.home)
          .filter(([path]) => !/compareRows\[\d+\]\.cells/.test(path))
          .map(([, value]) => value),
        ...Object.values(copy.nav),
        copy.whatsapp.cta,
        copy.whatsapp.ctaStart,
        copy.whatsapp.ctaContact,
        copy.whatsapp.reassurance,
      ].map((value) => value.trim().toLowerCase());
      const repeated = shown.filter((value, i) => shown.indexOf(value) !== i);
      expect(repeated, locale).toEqual([]);
    }
  });

  it("draws a different scene for every illustrated card on the home page", () => {
    const used = [...salesScenes, ...startScenes, "welcome"];
    expect(new Set(used).size).toBe(used.length);
    for (const scene of used) expect(SCENES).toContain(scene);
  });

  it("takes the site address from SITE_URL, then ORDER_BASE_URL", () => {
    expect(siteUrl({ SITE_URL: "https://servana.test/path", ORDER_BASE_URL: "https://order.test" })?.toString()).toBe("https://servana.test/");
    expect(siteUrl({ ORDER_BASE_URL: "https://order.test" })?.toString()).toBe("https://order.test/");
    expect(siteUrl({ SITE_URL: "not a url" })).toBeNull();
    expect(siteUrl({})).toBeNull();
  });

  it("keeps the comparison rows aligned with its columns in both languages", () => {
    for (const locale of ["id", "en"] as const) {
      const home = siteCopy[locale].home;
      for (const row of home.compareRows) expect(row.cells.length, row.label).toBe(home.compareColumns.length);
      expect(home.roadmapSoon.length).toBeGreaterThan(0);
    }
    expect(siteCopy.id.home.compareRows.length).toBe(siteCopy.en.home.compareRows.length);
    expect(siteCopy.id.home.roadmapSoon.length).toBe(siteCopy.en.home.roadmapSoon.length);
  });

  it("marks WhatsApp and email as available, since CRM sends through them", () => {
    for (const name of ["WhatsApp", "Email"]) expect(integrations.find((i) => i.name === name)?.status).toBe("available");
  });

  it("marks Servana Kiosk as coming soon, since it is not built yet", () => {
    expect(products.id.kiosk.status).toBe("soon");
  });
});

describe("legal pages", () => {
  it("has a privacy, terms and delete page in both languages with matching sections", async () => {
    const { legalCopy } = await import("@/lib/marketing/legal");
    const { LEGAL_DOCS, sitePaths } = await import("@/lib/marketing/routes");
    for (const doc of LEGAL_DOCS) {
      expect(legalCopy.id[doc].sections.length, doc).toBe(legalCopy.en[doc].sections.length);
      expect(sitePaths.legal("id", doc)).not.toBe(sitePaths.legal("en", doc));
    }
    expect(sitePaths.legal("id", "delete")).toBe("/hapus-akun");
    expect(sitePaths.legal("en", "privacy")).toBe("/en/privacy");
  });

  it("gives every legal page the machine date of its own printed date", async () => {
    const { legalCopy } = await import("@/lib/marketing/legal");
    const months: Record<string, string> = { November: "11" };
    for (const locale of ["id", "en"] as const) {
      for (const [doc, page] of Object.entries(legalCopy[locale])) {
        const [day, month, year] = page.updated.split(" ");
        expect(page.updatedIso, `${locale}/${doc}`).toBe(`${year}-${months[month]}-${day.padStart(2, "0")}`);
      }
    }
  });

  it("never promises a payment gateway or self-service deletion that does not exist", async () => {
    const { legalCopy } = await import("@/lib/marketing/legal");
    const text = JSON.stringify(legalCopy).toLowerCase();
    expect(text).not.toContain("hapus otomatis");
    expect(text).toContain("tidak memproses pembayaran online");
  });
});
