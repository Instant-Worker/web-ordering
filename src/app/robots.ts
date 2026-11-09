import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/marketing/site-url";

/**
 * Crawlers may read Servana's public site and nothing else on this host: not Servana Studio, Counter,
 * the APIs, or guest ordering pages (a table link carries its table's token). Whether merchants' menus
 * should be searchable is an open product decision; until then they stay out.
 */
export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/en", "/produk/", "/en/products/", "/integrasi", "/en/integrations", "/demo", "/en/demo", "/kebijakan-privasi", "/syarat-ketentuan", "/hapus-akun", "/refund-pembatalan", "/cara-komplain", "/en/privacy", "/en/terms", "/en/delete-account", "/en/refunds", "/en/complaints"],
      disallow: ["/admin", "/counter", "/api", "/order", "/monitoring"],
    },
    ...(base ? { sitemap: new URL("/sitemap.xml", base).toString() } : {}),
  };
}
