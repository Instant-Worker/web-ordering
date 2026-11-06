import type { Metadata } from "next";
import { pathFor, type SiteLocale, type SitePage } from "./routes";
import { siteUrl } from "./site-url";

/** Title, description and language alternates for a page of the public site. */
export function siteMetadata(locale: SiteLocale, page: SitePage, title: string, description: string): Metadata {
  const base = siteUrl();
  return {
    ...(base ? { metadataBase: base } : {}),
    title,
    description,
    alternates: {
      canonical: pathFor(locale, page),
      languages: { id: pathFor("id", page), en: pathFor("en", page), "x-default": pathFor("id", page) },
    },
    openGraph: { title, description, siteName: "Servana", locale: locale === "id" ? "id_ID" : "en_US", type: "website", images: [{ url: "/brand/og.png", width: 1200, height: 630, alt: "Servana" }] },
  };
}
