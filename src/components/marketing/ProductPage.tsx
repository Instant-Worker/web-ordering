import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, Info } from "lucide-react";
import type { CSSProperties } from "react";
import { integrations, products, siteCopy, type IntegrationCategory } from "@/lib/marketing/content";
import { sitePaths, type ProductSlug, type SiteLocale } from "@/lib/marketing/routes";
import { CtaBand } from "./CtaBand";
import { IntegrationChip } from "./IntegrationChip";
import { CounterMock, CrmMock, KioskMock, PhoneShot, StudioMock } from "./Mockups";
import { ProductIcon } from "./ProductIcon";
import { WhatsAppButton } from "./SiteContact";
import { SiteShell } from "./SiteShell";

const nth = (i: number) => ({ "--i": i }) as CSSProperties;

/** Which integrations matter on each product's page. */
const relevantIntegrations: Record<ProductSlug, IntegrationCategory[]> = {
  order: ["payment", "pos"],
  kiosk: ["payment", "pos"],
  counter: ["printer", "pos"],
  studio: ["pos", "payment"],
  crm: ["messaging"],
};

export function ProductPage({ locale, slug }: { locale: SiteLocale; slug: ProductSlug }) {
  const copy = siteCopy[locale];
  const product = products[locale][slug];
  const other = locale === "id" ? "en" : "id";
  const waMessage = copy.whatsapp.message.product(product.name);
  const related = integrations.filter((integration) => relevantIntegrations[slug].includes(integration.category));

  return (
    <SiteShell locale={locale} alternate={sitePaths.product(other, slug)} whatsappMessage={waMessage}>
      <section className={`product-hero product-hero--${slug}`} aria-labelledby="product-title">
        <div className="site-container product-hero__grid">
          <div className="product-hero__copy">
            <Link href={`${sitePaths.home(locale)}#produk`} className="site-link site-link--back hero__enter" style={nth(0)}>
              <ArrowLeft aria-hidden="true" />
              {copy.product.back}
            </Link>
            <p className="product-hero__name hero__enter" style={nth(1)}>
              <ProductIcon slug={slug} />
              {product.name}
              {product.status === "soon" ? <span className="site-badge">{copy.status.soon}</span> : null}
            </p>
            <h1 id="product-title" className="hero__title hero__enter" style={nth(2)}>
              {product.heroTitle}
            </h1>
            <p className="hero__body hero__enter" style={nth(3)}>
              {product.heroBody}
            </p>
            <div className="hero__ctas hero__enter" style={nth(4)}>
              <WhatsAppButton
                locale={locale}
                placement="product_hero"
                message={waMessage}
                label={copy.whatsapp.cta}
                hint={copy.whatsapp.opensNewTab}
              />
              <Link href={sitePaths.demo(locale)} className="site-button site-button--ghost">
                {copy.nav.demo}
                <ArrowRight aria-hidden="true" />
              </Link>
            </div>
            <p className="hero__reassure hero__enter" style={nth(5)}>
              {copy.whatsapp.reassurance}
            </p>
          </div>
          <div className="product-hero__visual hero__enter" style={nth(3)}>
            <ProductVisual slug={slug} locale={locale} label={product.heroTitle} />
          </div>
        </div>
      </section>

      <section className="site-section" aria-labelledby="product-sales-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <h2 id="product-sales-title">{product.salesTitle}</h2>
          </header>
          <ol className="sales-grid sales-grid--numbered">
            {product.sales.map((item, i) => (
              <li key={item.title} className="sales-card" data-reveal style={nth(i)}>
                <span className="sales-card__num" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <h3>{item.title}</h3>
                <p>{item.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="site-section site-section--tint" aria-labelledby="product-features-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <h2 id="product-features-title">{product.featuresTitle}</h2>
          </header>
          {product.status === "soon" ? (
            <p className="site-note" data-reveal>
              <Info aria-hidden="true" />
              {copy.product.soonNote}
            </p>
          ) : null}
          <ul className="feature-grid">
            {product.features.map((feature, i) => (
              <li key={feature.title} data-reveal style={nth(i)}>
                <Check aria-hidden="true" />
                <span>
                  <h3>{feature.title}</h3>
                  <p>{feature.body}</p>
                </span>
              </li>
            ))}
          </ul>
          {related.length ? (
            <ul className="integration-chips integration-chips--left" data-reveal>
              {related.map((integration) => (
                <li key={integration.name}>
                  <IntegrationChip integration={integration} statusLabel={copy.status[integration.status]} />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </section>

      <section className="site-section" aria-labelledby="pairs-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <h2 id="pairs-title">{copy.product.pairsTitle}</h2>
          </header>
          <ul className="product-grid product-grid--three">
            {product.pairsWith.map((pair, i) => {
              const pairCopy = products[locale][pair];
              return (
                <li key={pair} className={`product-card product-card--${pair}`} data-reveal style={nth(i)}>
                  <ProductIcon slug={pair} size="lg" />
                  <h3>
                    <Link href={sitePaths.product(locale, pair)} className="product-card__link">
                      {pairCopy.name}
                    </Link>
                    {pairCopy.status === "soon" ? <span className="site-badge">{copy.status.soon}</span> : null}
                  </h3>
                  <p className="product-card__tagline">{pairCopy.tagline}</p>
                  <span className="product-card__more" aria-hidden="true">
                    {copy.home.learnMore}
                    <ArrowRight />
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      <CtaBand locale={locale} title={copy.product.ctaTitle(product.name)} whatsappMessage={waMessage} />
    </SiteShell>
  );
}

function ProductVisual({ slug, locale, label }: { slug: ProductSlug; locale: SiteLocale; label: string }) {
  switch (slug) {
    case "order":
      return (
        <div className="product-visual product-visual--phones">
          <PhoneShot shot="dish" label={label} priority className="product-visual__back" />
          <PhoneShot shot="cart" label="" priority className="product-visual__front" />
        </div>
      );
    case "kiosk":
      return <KioskMock locale={locale} label={label} />;
    case "counter":
      return <CounterMock locale={locale} label={label} />;
    case "studio":
      return <StudioMock locale={locale} label={label} />;
    case "crm":
      return <CrmMock locale={locale} label={label} />;
  }
}
