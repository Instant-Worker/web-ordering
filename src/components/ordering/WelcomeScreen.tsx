"use client";

import type { MouseEvent } from "react";
import { ArrowRight, MapPin } from "lucide-react";
import { BackLink, BrandFooter } from "./BrandHeader";
import { LanguageToggle, StoreNotice } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";
import { TenantMark } from "./TenantMark";

/**
 * The welcome page a merchant or store link opens first when Studio asks for it ("Halaman sambutan
 * dulu"). Everything on it comes from the merchant's brand and store: cover, logo, name, tagline,
 * greeting, the store and whether it takes orders now. One button leads on: to the menu, or to the
 * store picker when the merchant's link has several stores to choose from.
 */
export function WelcomeScreen({ chooseStore }: { chooseStore: boolean }) {
  const router = useMotionRouter();
  const { tenant, copy } = useOrder();
  const brand = tenant.brand;
  const coverUrl = brand?.coverUrl ?? null;
  const markUrl = brand?.markUrl ?? brand?.logoUrl ?? null;
  const base = `/order/${encodeURIComponent(tenant.slug)}`;
  const next = chooseStore ? `${base}/stores` : `${base}/menu`;

  // A real link for keyboard, long-press and no-script; the route curtain when JavaScript runs.
  const go = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    router.push(next);
  };

  return (
    <section className={coverUrl ? "welcome welcome--cover" : "welcome"} aria-labelledby="welcome-title">
      {coverUrl ? (
        <div className="welcome__cover" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element -- merchant uploads live in object storage, not next/image. */}
          <img src={coverUrl} alt="" fetchPriority="high" decoding="async" />
        </div>
      ) : null}
      <div className="welcome__top">
        <BackLink />
        <LanguageToggle />
      </div>

      <div className="welcome__body">
        <TenantMark name={tenant.name} imageUrl={markUrl} fixture={!brand} />
        <h1 id="welcome-title" className="welcome__title">
          {tenant.name}
        </h1>
        {brand?.tagline ? <p className="welcome__tagline">{brand.tagline}</p> : null}
        {chooseStore ? null : (
          <p className="welcome__store">
            <MapPin size={15} aria-hidden />
            <span>{tenant.locationName}</span>
          </p>
        )}
        {brand?.salutation ? <p className="menu-greeting welcome__greeting">{copy.greeting(brand.salutation)}</p> : null}
      </div>

      {chooseStore ? null : <StoreNotice compact />}

      <div className="welcome__action">
        <a className="primary-button welcome__cta" href={next} onClick={go}>
          <span>{chooseStore ? copy.welcome.chooseStore : copy.welcome.viewMenu}</span>
          <ArrowRight size={18} aria-hidden />
        </a>
      </div>

      <BrandFooter />
    </section>
  );
}
