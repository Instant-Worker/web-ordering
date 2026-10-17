"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  BadgePercent,
  Boxes,
  Building2,
  CalendarX,
  ChartColumn,
  ClipboardList,
  GalleryHorizontal,
  HandCoins,
  LayoutGrid,
  Palette,
  Percent,
  QrCode,
  Receipt,
  ShieldCheck,
  Rocket,
  ScanSearch,
  SlidersHorizontal,
  Store,
  TrendingUp,
  UserCog,
  UserSearch,
  Users,
  UtensilsCrossed,
  Wallet,
} from "lucide-react";

const ICONS = {
  setup: Rocket,
  menu: UtensilsCrossed,
  banners: GalleryHorizontal,
  stock: Boxes,
  stores: Store,
  forms: ClipboardList,
  closures: CalendarX,
  settings: SlidersHorizontal,
  qr: QrCode,
  payments: Wallet,
  charges: Percent,
  promotions: BadgePercent,
  brand: Palette,
  staff: UserCog,
  receipt: Receipt,
  home: LayoutGrid,
  crm: Users,
  orders: ClipboardList,
  reports: ChartColumn,
  profit: TrendingUp,
  costs: HandCoins,
  anomalies: ScanSearch,
  merchants: Building2,
  admins: ShieldCheck,
  people: UserSearch,
  activity: Activity,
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
  switcher,
  label = "Bagian Studio",
}: {
  merchantName: string;
  logoUrl: string | null;
  roleName: string;
  items: StudioNavItem[];
  /** Shown under the merchant's name: the merchant and store switcher. */
  switcher?: ReactNode;
  label?: string;
}) {
  const pathname = usePathname();
  // The longest item address the page sits under is current, so a section home such as
  // /admin/platform is not also current on /admin/platform/admins.
  const currentHref = items
    .filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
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
    <nav className="studio-nav" aria-label={label}>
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
      {switcher}
      <ul ref={listRef}>
        {items.map((item) => {
          const Icon = ICONS[item.icon];
          const current = item.href === currentHref;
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
