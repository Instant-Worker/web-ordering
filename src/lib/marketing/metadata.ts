import type { Metadata } from "next";
import { pathFor, type SiteLocale, type SitePage } from "./routes";

/** Title, description and language alternates for a page of the public site. */
export function siteMetadata(locale: SiteLocale, page: SitePage, title: string, description: string): Metadata {
  return {
    title,
    description,
    alternates: {
      canonical: pathFor(locale, page),
      languages: { id: pathFor("id", page), en: pathFor("en", page), "x-default": pathFor("id", page) },
    },
    openGraph: { title, description, siteName: "Servana", locale: locale === "id" ? "id_ID" : "en_US", type: "website" },
  };
}
