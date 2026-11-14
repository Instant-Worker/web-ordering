"use client";

import { useState, type CSSProperties } from "react";
import { ChevronRight, LocateFixed } from "lucide-react";
import { byDistance, formatKm } from "@/lib/ordering/distance";
import type { GuestStore } from "@/server/order/stores";
import { BackLink } from "./BrandHeader";
import { DefaultCover } from "./DefaultCover";
import { LanguageToggle } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { TenantMark } from "./TenantMark";

type Located = GuestStore & { km: number | null };
type Status = "idle" | "locating" | "sorted" | "denied";

/**
 * Where the merchant's own link lands when it has several stores. The guest picks a store, or lets
 * the page sort them from the nearest; location is asked for only when they tap, and the list works
 * without it.
 */
export function StorePicker({
  stores,
  currentCode,
  chat = false,
  look,
}: {
  stores: GuestStore[];
  currentCode: string | null;
  /** The guest came from a WhatsApp link to Kak Servi: the chat opens on the store they pick. */
  chat?: boolean;
  /** One brand's stores, under that brand's name and mark rather than the page's (ADR-049). */
  look?: { name: string; markUrl: string | null };
}) {
  const { tenant, copy, locale } = useOrder();
  const text = copy.storePicker;
  const [list, setList] = useState<Located[]>(() => stores.map((store) => ({ ...store, km: null })));
  const [status, setStatus] = useState<Status>("idle");
  const markUrl = look ? look.markUrl : (tenant.brand?.markUrl ?? tenant.brand?.logoUrl ?? null);
  const canLocate = stores.some((store) => store.lat !== null && store.lng !== null);

  const locate = () => {
    if (!("geolocation" in navigator)) {
      setStatus("denied");
      return;
    }
    setStatus("locating");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setList(byDistance(stores, { lat: position.coords.latitude, lng: position.coords.longitude }));
        setStatus("sorted");
      },
      () => setStatus("denied"),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  };

  return (
    <section className="store-picker" aria-labelledby="store-picker-title">
      <BackLink />
      <header className="store-picker__header">
        <TenantMark name={look?.name ?? tenant.name} imageUrl={markUrl} fixture={!tenant.brand} compact />
        <LanguageToggle />
      </header>
      <h1 id="store-picker-title" className="store-picker__title">
        {text.title}
      </h1>
      <p className="store-picker__lead">{text.lead}</p>

      {canLocate ? (
        <button type="button" className="store-picker__locate" onClick={locate} disabled={status === "locating"}>
          <LocateFixed size={18} aria-hidden />
          <span>{status === "locating" ? text.locating : text.useLocation}</span>
        </button>
      ) : null}
      <p className="store-picker__status" role="status" aria-live="polite">
        {status === "sorted" ? text.sortedByDistance : status === "denied" ? text.locationDenied : ""}
      </p>

      <ul className="store-picker__list" aria-label={text.listLabel}>
        {list.map((store, index) => (
          <li key={store.code} style={{ "--i": index } as CSSProperties}>
            <a
              href={`/order/${encodeURIComponent(tenant.slug)}?store=${encodeURIComponent(store.code)}&via=picker${chat ? "&chat=1" : ""}`}
              aria-label={text.choose(store.name)}
              aria-current={store.code === currentCode ? "true" : undefined}
              className="store-card"
            >
              {store.coverUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- merchant uploads live in object storage, not next/image.
                <img className="store-card__cover" src={store.coverUrl} alt="" loading="lazy" decoding="async" />
              ) : (
                <DefaultCover kind="cover" className="store-card__cover default-art" />
              )}
              <span className="store-card__body">
                <strong>{store.name}</strong>
                {store.address ? <small>{store.address}</small> : null}
                <span className="store-card__meta">
                  <span className={`store-card__state store-card__state--${store.state}`}>
                    {store.state === "order" ? text.open : store.state === "closed" ? text.closed : text.menuOnly}
                  </span>
                  {store.km !== null ? <span>{text.away(formatKm(store.km, locale))}</span> : null}
                </span>
              </span>
              <ChevronRight size={18} aria-hidden className="store-card__chevron" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
