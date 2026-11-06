import type { MetadataRoute } from "next";
import { LEGAL_DOCS, pathFor, PRODUCT_SLUGS, type SitePage } from "@/lib/marketing/routes";
import { siteUrl } from "@/lib/marketing/site-url";

/** Every page of the public site in both languages. Empty until SITE_URL or ORDER_BASE_URL is set, since a sitemap needs absolute addresses. */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  if (!base) return [];
  const pages: SitePage[] = [
    { kind: "home" },
    ...PRODUCT_SLUGS.map((slug) => ({ kind: "product" as const, slug })),
    { kind: "integrations" },
    { kind: "demo" },
    ...LEGAL_DOCS.map((doc) => ({ kind: "legal" as const, doc })),
  ];
  const absolute = (path: string) => new URL(path, base).toString();
  return pages.map((page) => ({
    url: absolute(pathFor("id", page)),
    alternates: { languages: { id: absolute(pathFor("id", page)), en: absolute(pathFor("en", page)) } },
  }));
}
