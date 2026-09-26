"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, Percent, QrCode, Rocket, SlidersHorizontal, Store, Users, UtensilsCrossed, Wallet } from "lucide-react";

const ICONS = {
  setup: Rocket,
  menu: UtensilsCrossed,
  stores: Store,
  settings: SlidersHorizontal,
  qr: QrCode,
  payments: Wallet,
  charges: Percent,
  home: LayoutGrid,
  crm: Users,
} as const;

export interface StudioNavItem {
  href: string;
  label: string;
  icon: keyof typeof ICONS;
}

/** The merchant's sections. The current one is marked for screen readers and gets the sliding indicator. */
export function StudioNav({ merchantName, roleName, items }: { merchantName: string; roleName: string; items: StudioNavItem[] }) {
  const pathname = usePathname();
  return (
    <nav className="studio-nav" aria-label="Bagian Studio">
      <div className="studio-nav-merchant">
        <strong>{merchantName}</strong>
        <span>{roleName}</span>
      </div>
      <ul>
        {items.map((item) => {
          const Icon = ICONS[item.icon];
          const current = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link href={item.href} aria-current={current ? "page" : undefined}>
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
