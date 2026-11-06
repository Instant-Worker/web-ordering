"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Menu, X } from "lucide-react";
import { products, siteCopy } from "@/lib/marketing/content";
import { PRODUCT_SLUGS, sitePaths, type SiteLocale } from "@/lib/marketing/routes";
import { ProductIcon } from "./ProductIcon";
import { ServanaLogo } from "@/components/brand/ServanaLogo";
import { WhatsAppButton } from "./SiteContact";

/**
 * The site header: logo, a Products menu, Integrations, FAQ, the language switch, the demo form and
 * the WhatsApp button.
 * Under 960px everything folds into one panel behind a menu button. Both menus close on Escape, on a
 * click outside and when a link is followed.
 */
export function SiteHeader({ locale, alternate, whatsappMessage }: { locale: SiteLocale; alternate: string; whatsappMessage: string }) {
  const copy = siteCopy[locale];
  const list = products[locale];
  const [productsOpen, setProductsOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const productsId = useId();
  const panelId = useId();
  const productsRef = useRef<HTMLLIElement>(null);
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!productsOpen && !panelOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setProductsOpen(false);
      setPanelOpen(false);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (productsOpen && !productsRef.current?.contains(target)) setProductsOpen(false);
      if (panelOpen && !headerRef.current?.contains(target)) setPanelOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [productsOpen, panelOpen]);

  const close = () => {
    setProductsOpen(false);
    setPanelOpen(false);
  };
  const home = sitePaths.home(locale);

  return (
    <header className="site-header" ref={headerRef} data-open={panelOpen || undefined}>
      <div className="site-header__bar">
        <Link href={home} className="site-header__logo" aria-label={copy.nav.home} onClick={close}>
          <ServanaLogo height={36} />
        </Link>

        <button
          type="button"
          className="site-header__toggle"
          aria-expanded={panelOpen}
          aria-controls={panelId}
          onClick={() => setPanelOpen((open) => !open)}
        >
          {panelOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
          <span className="site-sr-only">{panelOpen ? copy.nav.closeMenu : copy.nav.openMenu}</span>
        </button>

        <nav id={panelId} className="site-header__panel" aria-label={copy.nav.label}>
          <ul className="site-nav">
            <li className="site-nav__products" ref={productsRef}>
              <button
                type="button"
                className="site-nav__link site-nav__trigger"
                aria-expanded={productsOpen}
                aria-controls={productsId}
                onClick={() => setProductsOpen((open) => !open)}
              >
                {copy.nav.products}
                <ChevronDown aria-hidden="true" />
              </button>
              <ul id={productsId} className="site-nav__menu" data-open={productsOpen || undefined}>
                {PRODUCT_SLUGS.map((slug) => (
                  <li key={slug}>
                    <Link href={sitePaths.product(locale, slug)} className="site-nav__product" onClick={close}>
                      <ProductIcon slug={slug} />
                      <span>
                        <strong>
                          {list[slug].name}
                          {list[slug].status === "soon" ? <em className="site-badge">{copy.status.soon}</em> : null}
                        </strong>
                        <small>{list[slug].tagline}</small>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
            <li>
              <Link href={sitePaths.integrations(locale)} className="site-nav__link" onClick={close}>
                {copy.nav.integrations}
              </Link>
            </li>
            <li>
              <Link href={`${home}#faq`} className="site-nav__link" onClick={close}>
                {copy.nav.faq}
              </Link>
            </li>
          </ul>
          <div className="site-header__actions">
            <Link href={alternate} className="site-lang" hrefLang={locale === "id" ? "en" : "id"} aria-label={copy.switchToLabel} onClick={close}>
              <span aria-hidden="true" className={locale === "id" ? "is-active" : undefined}>ID</span>
              <span aria-hidden="true" className={locale === "en" ? "is-active" : undefined}>EN</span>
            </Link>
            <Link href={sitePaths.demo(locale)} className="site-nav__link site-nav__demo" onClick={close}>
              {copy.nav.demo}
            </Link>
            <WhatsAppButton
              locale={locale}
              placement="header"
              message={whatsappMessage}
              label={copy.whatsapp.cta}
              hint={copy.whatsapp.opensNewTab}
              className="site-button site-button--whatsapp site-button--small"
            />
          </div>
        </nav>
      </div>
    </header>
  );
}
