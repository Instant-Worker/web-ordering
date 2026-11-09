/**
 * Paths of Servana's public site. Indonesian pages sit at the root and English pages under /en, so a
 * link shared in either language opens in that language.
 */

export type SiteLocale = "id" | "en";

export const PRODUCT_SLUGS = ["order", "kiosk", "counter", "studio", "crm"] as const;
export type ProductSlug = (typeof PRODUCT_SLUGS)[number];

export function isProductSlug(value: string): value is ProductSlug {
  return (PRODUCT_SLUGS as readonly string[]).includes(value);
}

export const sitePaths = {
  home: (locale: SiteLocale) => (locale === "id" ? "/" : "/en"),
  product: (locale: SiteLocale, slug: ProductSlug) => (locale === "id" ? `/produk/${slug}` : `/en/products/${slug}`),
  integrations: (locale: SiteLocale) => (locale === "id" ? "/integrasi" : "/en/integrations"),
  demo: (locale: SiteLocale) => (locale === "id" ? "/demo" : "/en/demo"),
  legal: (locale: SiteLocale, doc: LegalDoc) => (locale === "id" ? `/${LEGAL_SLUGS.id[doc]}` : `/en/${LEGAL_SLUGS.en[doc]}`),
};

/** The legal pages every store listing and sign-up screen links to. */
export const LEGAL_DOCS = ["privacy", "terms", "delete", "refund", "complaint"] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];
const LEGAL_SLUGS: Record<SiteLocale, Record<LegalDoc, string>> = {
  id: { privacy: "kebijakan-privasi", terms: "syarat-ketentuan", delete: "hapus-akun", refund: "refund-pembatalan", complaint: "cara-komplain" },
  en: { privacy: "privacy", terms: "terms", delete: "delete-account", refund: "refunds", complaint: "complaints" },
};

export type SitePage = { kind: "home" } | { kind: "product"; slug: ProductSlug } | { kind: "integrations" } | { kind: "demo" } | { kind: "legal"; doc: LegalDoc };

export function pathFor(locale: SiteLocale, page: SitePage): string {
  switch (page.kind) {
    case "home":
      return sitePaths.home(locale);
    case "product":
      return sitePaths.product(locale, page.slug);
    case "integrations":
      return sitePaths.integrations(locale);
    case "demo":
      return sitePaths.demo(locale);
    case "legal":
      return sitePaths.legal(locale, page.doc);
  }
}
