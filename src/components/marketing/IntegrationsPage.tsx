import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { CSSProperties } from "react";
import { integrations, siteCopy, type IntegrationCategory } from "@/lib/marketing/content";
import { sitePaths, type SiteLocale } from "@/lib/marketing/routes";
import { CtaBand } from "./CtaBand";
import { WhatsAppButton } from "./SiteContact";
import { SiteShell } from "./SiteShell";

const nth = (i: number) => ({ "--i": i }) as CSSProperties;
const order: IntegrationCategory[] = ["pos", "payment", "printer", "messaging"];

export function IntegrationsPage({ locale }: { locale: SiteLocale }) {
  const copy = siteCopy[locale];
  const page = copy.integrations;
  return (
    <SiteShell locale={locale} alternate={sitePaths.integrations(locale === "id" ? "en" : "id")} whatsappMessage={copy.whatsapp.message.integrations}>
      <section className="page-hero" aria-labelledby="integrations-page-title">
        <div className="site-container page-hero__inner">
          <p className="site-eyebrow hero__enter" style={nth(0)}>
            {page.eyebrow}
          </p>
          <h1 id="integrations-page-title" className="hero__title hero__enter" style={nth(1)}>
            {page.title}
          </h1>
          <p className="hero__body hero__enter" style={nth(2)}>
            {page.body}
          </p>
        </div>
      </section>

      {order.map((category) => {
        const items = integrations.filter((integration) => integration.category === category);
        if (items.length === 0) return null;
        return (
          <section key={category} className="site-section site-section--compact" aria-labelledby={`cat-${category}`}>
            <div className="site-container">
              <h2 id={`cat-${category}`} className="integration-cat" data-reveal>
                {page.categories[category]}
              </h2>
              <ul className="integration-grid">
                {items.map((integration, i) => (
                  <li key={integration.name} className="integration-card" data-status={integration.status} data-reveal style={nth(i)}>
                    <span className="integration-card__head">
                      <b>{integration.name}</b>
                      <span className={`site-status site-status--${integration.status}`}>{copy.status[integration.status]}</span>
                    </span>
                    <p>{integration.detail[locale]}</p>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        );
      })}

      <section className="site-section site-section--compact" aria-labelledby="ask-title">
        <div className="site-container site-ask" data-reveal>
          <h2 id="ask-title">{page.askTitle}</h2>
          <p>{page.askBody}</p>
          <div className="hero__ctas">
            <WhatsAppButton
              locale={locale}
              placement="integrations"
              message={copy.whatsapp.message.integrations}
              label={copy.whatsapp.cta}
              hint={copy.whatsapp.opensNewTab}
            />
            <Link href={sitePaths.demo(locale)} className="site-link">
              {copy.nav.demo}
              <ArrowRight aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>

      <CtaBand locale={locale} title={copy.home.ctaTitle} body={copy.home.ctaBody} whatsappMessage={copy.whatsapp.message.integrations} />
    </SiteShell>
  );
}
