import Link from "next/link";
import { products, siteCopy } from "@/lib/marketing/content";
import { PRODUCT_SLUGS, sitePaths, type SiteLocale } from "@/lib/marketing/routes";
import { Reveal } from "./Reveal";
import { ServanaLogo } from "./ServanaLogo";
import { SiteHeader } from "./SiteHeader";
import "@/app/marketing.css";

/**
 * Frame for every page of Servana's public site. The root layout declares `lang="en"` for the whole
 * app, so the site wrapper carries the page's own language for screen readers and translation tools.
 * `alternate` is the same page in the other language, for the language switch.
 */
export function SiteShell({ locale, alternate, children }: { locale: SiteLocale; alternate: string; children: React.ReactNode }) {
  const copy = siteCopy[locale];
  return (
    <div className="site" lang={copy.htmlLang}>
      <a href="#isi" className="site-skip">
        {copy.skipToContent}
      </a>
      <SiteHeader locale={locale} alternate={alternate} />
      <main id="isi" tabIndex={-1}>
        {children}
      </main>
      <SiteFooter locale={locale} />
      <Reveal />
    </div>
  );
}

function SiteFooter({ locale }: { locale: SiteLocale }) {
  const copy = siteCopy[locale];
  return (
    <footer className="site-footer">
      <div className="site-container site-footer__grid">
        <div className="site-footer__brand">
          <ServanaLogo tone="light" />
          <p>{copy.footer.tagline}</p>
        </div>
        <nav aria-label={copy.footer.products}>
          <h2>{copy.footer.products}</h2>
          <ul>
            {PRODUCT_SLUGS.map((slug) => (
              <li key={slug}>
                <Link href={sitePaths.product(locale, slug)}>{products[locale][slug].name}</Link>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label={copy.footer.company}>
          <h2>{copy.footer.company}</h2>
          <ul>
            <li>
              <Link href={sitePaths.integrations(locale)}>{copy.nav.integrations}</Link>
            </li>
            <li>
              <Link href={`${sitePaths.home(locale)}#faq`}>{copy.nav.faq}</Link>
            </li>
            <li>
              <Link href={sitePaths.demo(locale)}>{copy.nav.demo}</Link>
            </li>
            <li>
              <Link href="/admin/login">{copy.footer.staffLogin}</Link>
            </li>
          </ul>
        </nav>
      </div>
      <div className="site-container site-footer__base">
        <small>{copy.footer.rights(new Date().getFullYear())}</small>
      </div>
    </footer>
  );
}
