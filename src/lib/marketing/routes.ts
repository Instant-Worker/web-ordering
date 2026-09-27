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
};

export type SitePage = { kind: "home" } | { kind: "product"; slug: ProductSlug } | { kind: "integrations" } | { kind: "demo" };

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
  }
}
