import { legalCopy } from "@/lib/marketing/legal";
import { sitePaths, type LegalDoc, type SiteLocale } from "@/lib/marketing/routes";
import { WhatsAppButton } from "./SiteContact";
import { SiteShell } from "./SiteShell";

export function LegalPage({ locale, doc }: { locale: SiteLocale; doc: LegalDoc }) {
  const page = legalCopy[locale][doc];
  return (
    <SiteShell locale={locale} alternate={sitePaths.legal(locale === "id" ? "en" : "id", doc)} whatsappMessage={page.contactMessage}>
      <article className="legal site-container" aria-labelledby="legal-title">
        <h1 id="legal-title" className="hero__title">
          {page.title}
        </h1>
        <p className="legal__updated">
          {page.updatedLabel} <time dateTime={page.updatedIso}>{page.updated}</time>
        </p>
        <p className="legal__intro">{page.intro}</p>
        {page.sections.map((section) => (
          <section key={section.heading}>
            <h2>{section.heading}</h2>
            {section.paragraphs?.map((text) => <p key={text}>{text}</p>)}
            {section.items ? (
              <ul>
                {section.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}
          </section>
        ))}
        <aside className="legal__contact">
          <h2>{page.contactTitle}</h2>
          <p>{page.contactBody}</p>
          <p>
            <a href="mailto:hello@jamalullail.id">hello@jamalullail.id</a>
          </p>
          <WhatsAppButton locale={locale} placement="legal" message={page.contactMessage} label={page.contactCta} hint={siteHint(locale)} />
        </aside>
      </article>
    </SiteShell>
  );
}

const siteHint = (locale: SiteLocale) => (locale === "id" ? "(membuka WhatsApp)" : "(opens WhatsApp)");
