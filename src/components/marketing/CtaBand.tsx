import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { ServingArt } from "@/components/motion/ServingLoader";
import { siteCopy } from "@/lib/marketing/content";
import { sitePaths, type SiteLocale } from "@/lib/marketing/routes";

/** The closing call to book a demo, with the cloche from Servana's loaders lifting over it. */
export function CtaBand({ locale, title, body }: { locale: SiteLocale; title: string; body?: string }) {
  const copy = siteCopy[locale];
  return (
    <section className="cta-band" aria-labelledby="cta-title">
      <div className="site-container cta-band__inner" data-reveal>
        <div className="sl sl--cloche sl--lg cta-band__art" aria-hidden="true">
          <ServingArt scene="cloche" />
        </div>
        <div className="cta-band__copy">
          <h2 id="cta-title">{title}</h2>
          {body ? <p>{body}</p> : null}
        </div>
        <Link href={sitePaths.demo(locale)} className="site-button site-button--light">
          {copy.nav.demo}
          <ArrowRight aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
