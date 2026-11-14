"use client";

import type { ComponentType, CSSProperties } from "react";
import { ArrowLeft, ArrowUpRight, CalendarClock, ChevronDown, Globe, Instagram, MapPin, MessageCircle, Music2 } from "lucide-react";
import { reservationCopy } from "@/lib/ordering/reservation-copy";
import { brandLinks, type BrandLinkKind } from "@/lib/brand/links";
import { backLink } from "@/lib/ordering/back-link";
import { HistoryButton } from "./OrderHistoryExperience";
import { LoyaltyButton } from "./LoyaltySheet";
import { LanguageToggle, ServiceModeChip } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { DefaultCover } from "./DefaultCover";
import { TenantMark } from "./TenantMark";

/**
 * "Kembali ke <host>": the merchant's Back URL from Studio, for guests who came from its own site.
 * Opens in the same tab, like a browser's back. Nothing when the merchant has not set one.
 */
export function BackLink() {
  const { tenant, copy } = useOrder();
  const link = backLink(tenant.backUrl);
  if (!link) return null;
  return (
    <a className="back-link" href={link.href}>
      <ArrowLeft size={16} aria-hidden />
      <span>{copy.backTo(link.host)}</span>
    </a>
  );
}

/**
 * The top of the menu, dressed in the merchant's brand from Servana Studio: the store's cover photo
 * when there is one, the logo, the name in the brand's display font, the tagline and the greeting.
 * Without a cover it shows the default cover, a shorter one. A store that takes table
 * reservations gets a link to book one.
 */
export function MenuHeader({ reservationHref = null }: { reservationHref?: string | null }) {
  const { tenant, copy, entry, locale } = useOrder();
  const brand = tenant.brand;
  const coverUrl = brand?.coverUrl ?? null;
  const markUrl = brand?.markUrl ?? brand?.logoUrl ?? null;

  return (
    <header className="menu-header menu-header--cover">
      <BackLink />
      {/* No cover photo: the default cover, shorter, so a store without one does not push the menu down. */}
      <div className={coverUrl ? "menu-header__cover" : "menu-header__cover menu-header__cover--default"} aria-hidden="true">
        {coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- merchant uploads live in object storage, not next/image.
          <img src={coverUrl} alt="" fetchPriority="high" decoding="async" />
        ) : (
          <DefaultCover kind="cover" />
        )}
      </div>
      <div className="menu-header__corner">
        <LanguageToggle />
      </div>
      <div className="menu-header__bar">
        <TenantMark name={tenant.name} imageUrl={markUrl} fixture={!brand} compact />
        <div className="menu-header__store">
          <h1>{tenant.name}</h1>
          {brand?.tagline ? <p className="menu-header__tagline">{brand.tagline}</p> : null}
          <span className="menu-header__meta">
            {entry.canSwitchStore ? (
              // A full page load: the picked store decides the menu, prices and cart.
              <a
                className="store-switch"
                href={`/order/${encodeURIComponent(tenant.slug)}/stores`}
                aria-label={copy.storePicker.changeLabel(tenant.locationName)}
              >
                <MapPin size={14} aria-hidden />
                <span>{tenant.locationName}</span>
                <ChevronDown size={14} aria-hidden />
              </a>
            ) : (
              <span>{tenant.locationName}</span>
            )}
            {/* The table this QR belongs to, so the guest sees the order goes to the right one (#164). */}
            {entry.table ? <span className="service-chip table-chip">{copy.tableLabel} {entry.table.code}</span> : null}
            <ServiceModeChip />
            {reservationHref ? (
              <a className="service-chip reservation-chip" href={reservationHref}>
                <CalendarClock size={14} aria-hidden="true" />
                {reservationCopy(locale).menuLink}
              </a>
            ) : null}
            <HistoryButton />
            <LoyaltyButton />
          </span>
        </div>
      </div>
      {brand?.salutation ? <p className="menu-greeting">{copy.greeting(brand.salutation)}</p> : null}
    </header>
  );
}

const LINK_ICONS: Record<BrandLinkKind, ComponentType<{ size?: number; "aria-hidden"?: boolean }>> = {
  instagram: Instagram,
  tiktok: Music2,
  whatsapp: MessageCircle,
  website: Globe,
  maps: MapPin,
};

/** Where else guests can find the merchant, at the end of the menu. Hidden when Studio has none. */
export function BrandFooter() {
  const { tenant, copy } = useOrder();
  const links = tenant.brand ? brandLinks(tenant.brand) : [];
  if (!links.length) return null;

  return (
    <footer className="brand-footer" aria-labelledby="brand-footer-heading">
      <h2 id="brand-footer-heading">{copy.findUs}</h2>
      <ul>
        {links.map((link, index) => {
          const Icon = LINK_ICONS[link.kind];
          // Handles and hosts say where a link goes; a phone number or a maps URL does not, so those show only their kind.
          const detail = link.kind === "whatsapp" || link.kind === "maps" ? null : link.label;
          return (
            <li key={link.kind} style={{ "--i": index } as CSSProperties}>
              <a href={link.href} target="_blank" rel="noopener noreferrer">
                <Icon size={17} aria-hidden />
                <span>
                  <strong>{copy.brandLink[link.kind]}</strong>
                  {detail ? <small>{detail}</small> : null}
                </span>
                <ArrowUpRight size={15} aria-hidden />
              </a>
            </li>
          );
        })}
      </ul>
    </footer>
  );
}
