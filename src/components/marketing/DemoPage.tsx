import { Check } from "lucide-react";
import type { CSSProperties } from "react";
import { products, siteCopy } from "@/lib/marketing/content";
import type { SalesContact } from "@/lib/marketing/demo-request";
import { PRODUCT_SLUGS, sitePaths, type SiteLocale } from "@/lib/marketing/routes";
import { DemoForm } from "./DemoForm";
import { SiteShell } from "./SiteShell";

const nth = (i: number) => ({ "--i": i }) as CSSProperties;

export function DemoPage({ locale, contact }: { locale: SiteLocale; contact: SalesContact }) {
  const copy = siteCopy[locale];
  const page = copy.demo;
  return (
    <SiteShell locale={locale} alternate={sitePaths.demo(locale === "id" ? "en" : "id")}>
      <section className="demo" aria-labelledby="demo-title">
        <div className="site-container demo__grid">
          <div className="demo__intro">
            <p className="site-eyebrow hero__enter" style={nth(0)}>
              {page.eyebrow}
            </p>
            <h1 id="demo-title" className="hero__title hero__enter" style={nth(1)}>
              {page.title}
            </h1>
            <p className="hero__body hero__enter" style={nth(2)}>
              {page.body}
            </p>
            <h2 className="demo__expect-title hero__enter" style={nth(3)}>
              {page.expectTitle}
            </h2>
            <ul className="demo__expect hero__enter" style={nth(4)}>
              {page.expect.map((item) => (
                <li key={item}>
                  <Check aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <div className="demo__card hero__enter" style={nth(2)}>
            <DemoForm locale={locale} productNames={PRODUCT_SLUGS.map((slug) => products[locale][slug].name)} contact={contact} />
          </div>
        </div>
      </section>
    </SiteShell>
  );
}
