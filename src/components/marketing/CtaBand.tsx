import Link from "next/link";
import { ServingArt } from "@/components/motion/ServingLoader";
import { siteCopy } from "@/lib/marketing/content";
import { sitePaths, type SiteLocale } from "@/lib/marketing/routes";
import { WhatsAppButton } from "./SiteContact";

/** The closing call to chat on WhatsApp or book a demo, with the cloche from Servana's loaders lifting over it. */
export function CtaBand({ locale, title, body, whatsappMessage }: { locale: SiteLocale; title: string; body?: string; whatsappMessage: string }) {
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
        <div className="cta-band__actions">
          <WhatsAppButton
            locale={locale}
            placement="cta_band"
            message={whatsappMessage}
            label={copy.whatsapp.cta}
            hint={copy.whatsapp.opensNewTab}
          />
          <Link href={sitePaths.demo(locale)} className="site-link site-link--light">
            {copy.whatsapp.orForm}
          </Link>
        </div>
      </div>
    </section>
  );
}
