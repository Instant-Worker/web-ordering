"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeftRight, Building2, ChevronDown, Search, ShieldCheck, Store } from "lucide-react";

export interface SwitcherMerchant {
  slug: string;
  name: string;
  status: "active" | "suspended" | "closed";
}

export interface SwitcherStore {
  id: string;
  name: string;
  isActive: boolean;
}

const STATUS_LABEL: Record<SwitcherMerchant["status"], string> = {
  active: "Aktif",
  suspended: "Ditangguhkan",
  closed: "Ditutup",
};

/** The Studio section the person is on, so switching merchant keeps them on it (`/menu/<id>` becomes `/menu`). */
function sectionOf(pathname: string, slug: string): string {
  const rest = pathname.slice(`/admin/m/${slug}`.length).split("/").filter(Boolean);
  return rest.length ? `/${rest[0]}` : "";
}

/**
 * Jumps to another merchant (same section) or to one of this merchant's stores. Staff see only the
 * merchants they belong to; a platform admin sees every merchant, with a search box and a link to the
 * platform console. Closes on Escape and when focus or a click leaves it.
 */
export function MerchantSwitcher({
  currentSlug,
  merchants,
  stores,
  platformAdmin,
}: {
  currentSlug: string;
  merchants: SwitcherMerchant[];
  stores: SwitcherStore[];
  platformAdmin: boolean;
}) {
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const searchId = useId();
  const section = sectionOf(pathname, currentSlug);
  const others = merchants.filter((m) => m.slug !== currentSlug);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? others.filter((m) => m.name.toLowerCase().includes(q) || m.slug.includes(q)) : others;
    return list.slice(0, 50);
  }, [others, query]);

  // Close after navigating.
  useEffect(() => {
    if (detailsRef.current) detailsRef.current.open = false;
  }, [pathname]);

  if (!others.length && stores.length < 2 && !platformAdmin) return null;

  return (
    <details
      ref={detailsRef}
      className="studio-switcher"
      onKeyDown={(event) => {
        if (event.key === "Escape" && detailsRef.current?.open) {
          detailsRef.current.open = false;
          detailsRef.current.querySelector("summary")?.focus();
        }
      }}
      onBlur={(event) => {
        if (detailsRef.current && !detailsRef.current.contains(event.relatedTarget as Node | null)) detailsRef.current.open = false;
      }}
    >
      <summary>
        <ArrowLeftRight size={16} aria-hidden="true" />
        <span>Ganti merchant/toko</span>
        <ChevronDown size={16} aria-hidden="true" className="studio-switcher-chevron" />
      </summary>
      <div className="studio-switcher-panel">
        {stores.length > 0 && (
          <section aria-labelledby={`${searchId}-stores`}>
            <h3 id={`${searchId}-stores`}>Toko di merchant ini</h3>
            <ul>
              {stores.map((store) => (
                <li key={store.id}>
                  <Link href={`/admin/m/${currentSlug}/stores/${store.id}`}>
                    <Store size={16} aria-hidden="true" />
                    <span>{store.name}</span>
                    {!store.isActive && <span className="studio-chip">Nonaktif</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        {others.length > 0 && (
          <section aria-labelledby={`${searchId}-merchants`}>
            <h3 id={`${searchId}-merchants`}>Merchant lain</h3>
            {others.length > 6 && (
              <label className="studio-switcher-search" htmlFor={searchId}>
                <Search size={16} aria-hidden="true" />
                <span className="admin-visually-hidden">Cari merchant</span>
                <input
                  id={searchId}
                  type="search"
                  value={query}
                  placeholder="Cari nama atau link merchant"
                  autoComplete="off"
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            )}
            <ul aria-live="polite">
              {shown.map((merchant) => (
                <li key={merchant.slug}>
                  <Link href={`/admin/m/${merchant.slug}${section}`}>
                    <Building2 size={16} aria-hidden="true" />
                    <span>{merchant.name}</span>
                    {merchant.status !== "active" && (
                      <span className="studio-chip" data-tone="warning">
                        {STATUS_LABEL[merchant.status]}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
              {!shown.length && <li className="admin-muted">Tidak ada merchant yang cocok.</li>}
            </ul>
          </section>
        )}
        {platformAdmin && (
          <Link href="/admin/platform" className="studio-switcher-console">
            <ShieldCheck size={16} aria-hidden="true" />
            Konsol platform
          </Link>
        )}
      </div>
    </details>
  );
}
