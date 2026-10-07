"use client";

import type { CSSProperties, ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { GuestBrandOption } from "@/server/order/brand-choice";
import { LanguageToggle } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { RouteCurtain } from "./RouteTransition";
import { TenantMark } from "./TenantMark";

const storesHref = (slug: string, key?: string) =>
  `/order/${encodeURIComponent(slug)}/stores${key ? `?brand=${encodeURIComponent(key)}` : ""}`;

/**
 * Where the merchant's link lands when two or more of its brands take orders (ADR-049). Each card wears
 * its own brand's colours and font; the page around it wears the merchant's main brand.
 */
export function BrandPicker({
  brands,
  merchant,
  currentKey,
  unknownBrand,
}: {
  brands: GuestBrandOption[];
  /** The main brand, named in the header. */
  merchant: { name: string; markUrl: string | null };
  /** The brand of the store the guest already picked, if any. */
  currentKey: string | null;
  /** The link asked for a brand that is not offered. */
  unknownBrand: boolean;
}) {
  const { tenant, copy } = useOrder();
  const text = copy.brandPicker;

  return (
    <section className="store-picker" aria-labelledby="brand-picker-title">
      <header className="store-picker__header">
        <TenantMark name={merchant.name} imageUrl={merchant.markUrl} compact />
        <LanguageToggle />
      </header>
      <h1 id="brand-picker-title" className="store-picker__title">
        {text.title}
      </h1>
      <p className="store-picker__lead">{text.lead}</p>
      {unknownBrand ? (
        <p className="brand-picker__notice" role="status">
          {text.unknown}
        </p>
      ) : null}

      <ul className="store-picker__list" aria-label={text.listLabel}>
        {brands.map((brand, index) => (
          <li key={brand.key} style={{ "--i": index } as CSSProperties}>
            <a
              href={storesHref(tenant.slug, brand.key)}
              aria-label={text.choose(brand.name)}
              aria-current={brand.key === currentKey ? "true" : undefined}
              className="brand-card"
              style={brand.style as CSSProperties}
            >
              <span className="brand-card__mark" aria-hidden>
                {brand.markUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- merchant uploads live in object storage, not next/image.
                  <img src={brand.markUrl} alt="" loading="lazy" decoding="async" />
                ) : (
                  brand.name.trim().charAt(0).toUpperCase()
                )}
              </span>
              <span className="brand-card__body">
                <strong>{brand.name}</strong>
                {brand.tagline ? <small>{brand.tagline}</small> : null}
                <span className="brand-card__meta">{text.stores(brand.storeCount)}</span>
              </span>
              <ChevronRight size={18} aria-hidden className="store-card__chevron" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A part of the page in one brand's look: its variables, and its own route curtain so the page
 * transition shows that brand's mark rather than the layout's.
 */
export function BrandScope({ look, children }: { look: { name: string; markUrl: string | null; style: Record<string, string> }; children?: ReactNode }) {
  return (
    <div style={look.style as CSSProperties}>
      <RouteCurtain name={look.name} markUrl={look.markUrl} scope="page" />
      {children}
    </div>
  );
}

/** Back from one brand's stores to the brand picker. */
export function BrandBackLink() {
  const { tenant, copy } = useOrder();
  return (
    <a className="brand-back" href={storesHref(tenant.slug)}>
      <ChevronLeft size={18} aria-hidden />
      {copy.brandPicker.allBrands}
    </a>
  );
}
