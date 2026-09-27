"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Boxes,
  LayoutGrid,
  Palette,
  Percent,
  QrCode,
  Receipt,
  Rocket,
  SlidersHorizontal,
  Store,
  UserCog,
  Users,
  UtensilsCrossed,
  Wallet,
} from "lucide-react";

const ICONS = {
  setup: Rocket,
  menu: UtensilsCrossed,
  stock: Boxes,
  stores: Store,
  settings: SlidersHorizontal,
  qr: QrCode,
  payments: Wallet,
  charges: Percent,
  brand: Palette,
  staff: UserCog,
  receipt: Receipt,
  home: LayoutGrid,
  crm: Users,
} as const;

export interface StudioNavItem {
  href: string;
  label: string;
  icon: keyof typeof ICONS;
}

/** The merchant's sections. The current one is marked for screen readers and gets the sliding indicator. */
export function StudioNav({
  merchantName,
  logoUrl,
  roleName,
  items,
}: {
  merchantName: string;
  logoUrl: string | null;
  roleName: string;
  items: StudioNavItem[];
}) {
  const pathname = usePathname();
  const listRef = useRef<HTMLUListElement>(null);
  // On a phone the sections are one scrolling row; bring the current one into view after each navigation.
  useEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !current || list.scrollWidth <= list.clientWidth) return;
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const left =
      current.offsetLeft - (list.clientWidth - current.offsetWidth) / 2;
    list.scrollTo({
      left: Math.max(0, left),
      behavior: reduce ? "auto" : "smooth",
    });
  }, [pathname]);
  return (
    <nav className="studio-nav" aria-label="Bagian Studio">
      <div className="studio-nav-merchant" data-logo={Boolean(logoUrl)}>
        {logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logoUrl} alt="" width={40} height={40} />
        ) : (
          <span className="studio-nav-initial" aria-hidden="true">
            {merchantName.trim().charAt(0).toUpperCase()}
          </span>
        )}
        <span>
          <strong>{merchantName}</strong>
          <span>{roleName}</span>
        </span>
      </div>
      <ul ref={listRef}>
        {items.map((item) => {
          const Icon = ICONS[item.icon];
          const current =
            pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={current ? "page" : undefined}
              >
                <Icon size={18} aria-hidden="true" />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
