import Link from "next/link";
import { company, products, siteCopy } from "@/lib/marketing/content";
import { LEGAL_DOCS, PRODUCT_SLUGS, sitePaths, type SiteLocale } from "@/lib/marketing/routes";
import { legalFooter, legalNavLabel } from "@/lib/marketing/legal";
import { formatWhatsApp, readSalesContact, whatsappLink } from "@/lib/marketing/demo-request";
import { CurrentYear } from "./CurrentYear";
import { Reveal } from "./Reveal";
import { SiteContactProvider, WhatsAppButton } from "./SiteContact";
import { ServanaLogo } from "@/components/brand/ServanaLogo";
import { SiteHeader } from "./SiteHeader";
import "@/app/marketing.css";

/**
 * Frame for every page of Servana's public site. The root layout declares `lang="en"` for the whole
 * app, so the site wrapper carries the page's own language for screen readers and translation tools.
 * `alternate` is the same page in the other language, for the language switch. `whatsappMessage` is
 * what the floating WhatsApp button has already typed for the visitor on this page.
 */
export function SiteShell({
  locale,
  alternate,
  whatsappMessage,
  children,
}: {
  locale: SiteLocale;
  alternate: string;
  whatsappMessage: string;
  children: React.ReactNode;
}) {
  const copy = siteCopy[locale];
  return (
    <SiteContactProvider contact={readSalesContact()}>
      <div className="site" lang={copy.htmlLang}>
        <a href="#isi" className="site-skip">
          {copy.skipToContent}
        </a>
        <SiteHeader locale={locale} alternate={alternate} whatsappMessage={whatsappMessage} />
        <main id="isi" tabIndex={-1}>
          {children}
        </main>
        <SiteFooter locale={locale} />
        <WhatsAppButton
          locale={locale}
          placement="float"
          message={whatsappMessage}
          label={copy.whatsapp.cta}
          hint={copy.whatsapp.opensNewTab}
          className="site-float-wa"
        />
        <Reveal />
      </div>
    </SiteContactProvider>
  );
}

function SiteFooter({ locale }: { locale: SiteLocale }) {
  const copy = siteCopy[locale];
  const { whatsapp } = readSalesContact();
  return (
    <footer className="site-footer">
      <div className="site-container site-footer__grid">
        <div className="site-footer__brand">
          <ServanaLogo tone="gelap" height={36} />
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
            {whatsapp ? (
              <li>
                <a href={whatsappLink(whatsapp, copy.whatsapp.message.home)} target="_blank" rel="noopener noreferrer">
                  WhatsApp {formatWhatsApp(whatsapp)}
                </a>
              </li>
            ) : null}
            <li>
              <Link href="/admin/login">{copy.footer.staffLogin}</Link>
            </li>
          </ul>
        </nav>
      </div>
      <div className="site-container site-footer__base">
        <nav aria-label={legalNavLabel[locale]} className="site-footer__legal">
          {LEGAL_DOCS.map((doc) => (
            <Link key={doc} href={sitePaths.legal(locale, doc)}>
              {legalFooter[locale][doc]}
            </Link>
          ))}
        </nav>
        <address className="site-footer__company">
          <span>{company.name}</span>
          <span>
            {copy.footer.nib} {company.nib}
          </span>
          <span>{company.address}</span>
          <a href={`mailto:${company.email}`}>{company.email}</a>
        </address>
        <small>
          © <CurrentYear builtIn={new Date().getFullYear()} /> {company.name}
        </small>
      </div>
    </footer>
  );
}
