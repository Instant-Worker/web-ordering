import Link from "next/link";
import { ArrowDown, ArrowRight, Calculator, Check, Gift, HandCoins, Languages, MessageCircle, Minus, Palette, Plug, QrCode, Rocket, Store, Wallet } from "lucide-react";
import type { CSSProperties } from "react";
import { integrations, products, siteCopy } from "@/lib/marketing/content";
import { PRODUCT_SLUGS, sitePaths, type SiteLocale } from "@/lib/marketing/routes";
import { Scene, type SceneName } from "./Illustrations";
import { IntegrationChip } from "./IntegrationChip";
import { PayFlow } from "./PayFlow";
import { Journey } from "./Journey";
import { PhoneShot } from "./Mockups";
import { ProductIcon } from "./ProductIcon";
import { DemoForm } from "./DemoForm";
import { WhatsAppButton } from "./SiteContact";
import { SiteShell } from "./SiteShell";

const nth = (i: number) => ({ "--i": i }) as CSSProperties;
/** Scenes and icons for the home page's cards, by position. A card past the end reuses the first. */
export const salesScenes: SceneName[] = ["scan", "addon", "return", "sync"];
export const startScenes: SceneName[] = ["hello", "demo", "live"];
export const strengthIcons = [QrCode, Gift, MessageCircle, Calculator, Wallet, Rocket];
export const localIcons = [Palette, HandCoins, Languages, Plug];

export function HomePage({ locale }: { locale: SiteLocale }) {
  const copy = siteCopy[locale];
  const home = copy.home;
  const list = products[locale];
  const wa = copy.whatsapp;

  return (
    <SiteShell locale={locale} alternate={sitePaths.home(locale === "id" ? "en" : "id")} whatsappMessage={wa.message.home}>
      <section className="hero" aria-labelledby="hero-title">
        <div className="site-container hero__grid">
          <div className="hero__copy">
            <p className="site-eyebrow hero__enter" style={nth(0)}>
              {home.eyebrow}
            </p>
            <h1 id="hero-title" className="hero__title hero__enter" style={nth(1)}>
              {home.title}
            </h1>
            <p className="hero__body hero__enter" style={nth(2)}>
              {home.body}
            </p>
            <div className="hero__ctas hero__enter" style={nth(3)}>
              <WhatsAppButton locale={locale} placement="hero" message={wa.message.home} label={wa.cta} hint={wa.opensNewTab} />
              <a href="#cara-kerja" className="site-button site-button--ghost">
                {home.primaryCta}
                <ArrowDown aria-hidden="true" />
              </a>
            </div>
            <p className="hero__reassure hero__enter" style={nth(4)}>
              {wa.reassurance}
            </p>
            <ul className="hero__proof hero__enter" style={nth(5)}>
              {home.proof.map((item) => (
                <li key={item}>
                  <Check aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          <div className="hero__visual">
            <svg className="hero__steam" viewBox="0 0 120 80" aria-hidden="true" focusable="false">
              <path style={nth(0)} d="M30 78c-10-12 10-20 0-34s10-22 0-36" />
              <path style={nth(3)} d="M60 78c-10-12 10-20 0-34s10-22 0-36" />
              <path style={nth(6)} d="M90 78c-10-12 10-20 0-34s10-22 0-36" />
            </svg>
            <PhoneShot shot="menu" label={list.order.heroTitle} priority className="hero__phone" />
            <div className="hero-card hero-card--order" aria-hidden="true">
              <span className="hero-card__icon">
                <Store />
              </span>
              <span>
                <b>{home.heroCards.order}</b>
                <small>A014 · {home.heroCards.orderItems}</small>
              </span>
            </div>
            <div className="hero-card hero-card--ticket" aria-hidden="true">
              <span className="hero-card__ticket">
                <i />
                <i />
                <i />
              </span>
              <b>{home.heroCards.printed}</b>
            </div>
            <div className="hero-card hero-card--points" aria-hidden="true">
              <b>{home.heroCards.points}</b>
              <small>{home.heroCards.member}</small>
            </div>
          </div>
        </div>
      </section>

      <section className="site-section" aria-labelledby="sales-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.salesEyebrow}</p>
            <h2 id="sales-title">{home.salesTitle}</h2>
          </header>
          <ol className="sales-grid">
            {home.sales.map((item, i) => {
              const scene = salesScenes[i] ?? salesScenes[0];
              return (
                <li key={item.title} className="sales-card sales-card--scene" data-reveal style={nth(i)}>
                  <Scene name={scene} className="sales-card__scene" />
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </li>
              );
            })}
          </ol>
        </div>
      </section>

      <section className="site-section" id="kekuatan" aria-labelledby="strengths-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.strengthsEyebrow}</p>
            <h2 id="strengths-title">{home.strengthsTitle}</h2>
          </header>
          <ul className="strength-grid">
            {home.strengths.map((item, i) => {
              const Icon = strengthIcons[i] ?? strengthIcons[0];
              return (
                <li key={item.title} className="strength-card" data-reveal style={nth(i)}>
                  <span className="strength-card__icon">
                    <Icon aria-hidden="true" />
                  </span>
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      <section className="site-section site-section--tint" id="cara-kerja" aria-labelledby="journey-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.journeyEyebrow}</p>
            <h2 id="journey-title">{home.journeyTitle}</h2>
          </header>
          <div data-reveal>
            <Journey locale={locale} steps={home.journey} label={home.journeyLabel} />
          </div>
        </div>
      </section>

      <section className="site-section" id="alur-bayar" aria-labelledby="payflow-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.payFlow.eyebrow}</p>
            <h2 id="payflow-title">{home.payFlow.title}</h2>
            <p>{home.payFlow.body}</p>
          </header>
          <div data-reveal>
            <PayFlow copy={home.payFlow} />
          </div>
        </div>
      </section>

      <section className="site-section" id="produk" aria-labelledby="products-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.productsEyebrow}</p>
            <h2 id="products-title">{home.productsTitle}</h2>
            <p>{home.productsBody}</p>
          </header>
          <ul className="product-grid">
            {PRODUCT_SLUGS.map((slug, i) => {
              const product = list[slug];
              return (
                <li key={slug} className={`product-card product-card--${slug}`} data-reveal style={nth(i)}>
                  <ProductIcon slug={slug} size="lg" />
                  <h3>
                    <Link href={sitePaths.product(locale, slug)} className="product-card__link">
                      {product.name}
                    </Link>
                    {product.status === "soon" ? <span className="site-badge">{copy.status.soon}</span> : null}
                  </h3>
                  <p className="product-card__tagline">{product.tagline}</p>
                  {product.sales[0] ? <p>{product.sales[0].body}</p> : null}
                  <span className="product-card__more" aria-hidden="true">
                    <ArrowRight />
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      <section className="site-section site-section--tint" id="segera" aria-labelledby="roadmap-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.roadmapEyebrow}</p>
            <h2 id="roadmap-title">{home.roadmapTitle}</h2>
            <p>{home.roadmapBody}</p>
          </header>
          <ul className="roadmap-grid">
            {home.roadmapSoon.map((item, i) => (
              <li key={item.title} className="roadmap-card" data-reveal style={nth(i)}>
                <span className="site-badge">{copy.status.soon}</span>
                <h3>{item.title}</h3>
                <p>{item.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="site-section site-section--dark" aria-labelledby="local-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.localEyebrow}</p>
            <h2 id="local-title">{home.localTitle}</h2>
          </header>
          <ul className="local-grid">
            {home.local.map((item, i) => {
              const Icon = localIcons[i] ?? localIcons[0];
              return (
                <li key={item.title} data-reveal style={nth(i)}>
                  <Icon aria-hidden="true" />
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      <section className="site-section" id="bandingkan" aria-labelledby="compare-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.compareEyebrow}</p>
            <h2 id="compare-title">{home.compareTitle}</h2>
            <p>{home.compareBody}</p>
          </header>
          <div className="compare" data-reveal>
            <table className="compare__table">
              <thead>
                <tr>
                  <th scope="col">
                    <span className="site-sr-only">{home.compareFeature}</span>
                  </th>
                  {home.compareColumns.map((column, i) => (
                    <th key={column} scope="col" className={i === 0 ? "compare__us" : undefined}>
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {home.compareRows.map((row) => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    {row.cells.map((cell, i) => (
                      <td key={i} className={`compare__cell compare__cell--${cell}${i === 0 ? " compare__us" : ""}`}>
                        {cell === "yes" ? <Check aria-hidden="true" /> : cell === "no" ? <Minus aria-hidden="true" /> : null}
                        <span>{home.compareLegend[cell]}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="compare__note">{home.compareNote}</p>
          </div>
        </div>
      </section>

      <section className="site-section" aria-labelledby="integrations-title">
        <div className="site-container integrations-teaser" data-reveal>
          <header className="site-section__head">
            <p className="site-eyebrow">{home.integrationsEyebrow}</p>
            <h2 id="integrations-title">{home.integrationsTitle}</h2>
          </header>
          <ul className="integration-chips">
            {integrations.map((integration, i) => (
              <li key={integration.name} style={nth(i)}>
                <IntegrationChip integration={integration} statusLabel={copy.status[integration.status]} />
              </li>
            ))}
          </ul>
          <Link href={sitePaths.integrations(locale)} className="site-link">
            {home.integrationsCta}
            <ArrowRight aria-hidden="true" />
          </Link>
        </div>
      </section>

      <section className="site-section site-section--tint" id="harga" aria-labelledby="pricing-title">
        <div className="site-container" data-reveal>
          <header className="site-section__head">
            <p className="site-eyebrow">{home.pricingEyebrow}</p>
            <h2 id="pricing-title">{home.pricingTitle}</h2>
            <p>{home.pricingBody}</p>
          </header>
          <ul className="plans">
            {home.pricingPlans.map((plan) => (
              <li key={plan.name} className="plan-card">
                <h3>{plan.name}</h3>
                <p className="plan-card__price">
                  <strong>{plan.price}</strong>
                  {plan.unit ? <span> {plan.unit}</span> : null}
                </p>
                <p>{plan.blurb}</p>
                <ul className="plan-card__features">
                  {plan.features.map((feature) => (
                    <li key={feature}>{feature}</li>
                  ))}
                </ul>
                <WhatsAppButton locale={locale} placement="pricing" message={wa.message.pricing(plan.name)} label={plan.cta} hint={wa.opensNewTab} />
              </li>
            ))}
          </ul>
          <p className="plans__fee">{home.pricingFee}</p>
        </div>
      </section>

      <section className="site-section site-section--tint" aria-labelledby="start-title">
        <div className="site-container">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.startEyebrow}</p>
            <h2 id="start-title">{home.startTitle}</h2>
          </header>
          <ol className="start-steps">
            {home.start.map((step, i) => (
              <li key={step.title} data-reveal style={nth(i)}>
                <span className="start-steps__art" aria-hidden="true">
                  <Scene name={startScenes[i] ?? startScenes[0]} />
                  <span className="start-steps__num">{i + 1}</span>
                </span>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
          <div className="start-steps__cta" data-reveal>
            <WhatsAppButton locale={locale} placement="start" message={wa.message.home} label={wa.ctaStart} hint={wa.opensNewTab} />
          </div>
        </div>
      </section>

      <section className="site-section" id="faq" aria-labelledby="faq-title">
        <div className="site-container faq">
          <header className="site-section__head" data-reveal>
            <p className="site-eyebrow">{home.faqEyebrow}</p>
            <h2 id="faq-title">{home.faqTitle}</h2>
          </header>
          <div className="faq__list" data-reveal>
            {home.faq.map((item) => (
              <details key={item.q} className="faq__item">
                <summary>{item.q}</summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="contact" id="kontak" aria-labelledby="contact-title">
        <div className="site-container contact__inner" data-reveal>
          <div className="contact__copy">
            <Scene name="welcome" className="contact__scene" />
            <p className="site-eyebrow">{home.contactEyebrow}</p>
            <h2 id="contact-title">{home.contactTitle}</h2>
            <p>{home.contactBody}</p>
            <ul className="contact__points">
              {home.contactPoints.map((point) => (
                <li key={point}>
                  <Check aria-hidden="true" />
                  {point}
                </li>
              ))}
            </ul>
            <WhatsAppButton locale={locale} placement="contact" message={wa.message.home} label={wa.ctaContact} hint={wa.opensNewTab} className="site-button site-button--whatsapp site-button--large" />
          </div>
          <div className="contact__form">
            <h3>{home.contactFormTitle}</h3>
            <DemoForm locale={locale} productNames={PRODUCT_SLUGS.map((slug) => list[slug].name)} variant="short" />
          </div>
        </div>
      </section>
    </SiteShell>
  );
}
