"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface CrmTab {
  href: string;
  label: string;
}

/** CRM sections. The overview matches only itself; the others match their sub-pages too. */
export function CrmTabs({ tabs }: { tabs: CrmTab[] }) {
  const pathname = usePathname();
  return (
    <nav className="crm-tabs" aria-label="Bagian CRM">
      {tabs.map((tab, index) => {
        const current = index === 0 ? pathname === tab.href : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
        return (
          <Link key={tab.href} href={tab.href} aria-current={current ? "page" : undefined}>
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
