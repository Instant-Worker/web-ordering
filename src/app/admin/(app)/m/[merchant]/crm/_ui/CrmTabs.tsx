"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { currentCrmTab, type CrmTab } from "@/lib/studio/crm-tabs";

/**
 * The five CRM tabs. On a phone the tabs scroll sideways; the strip starts at the tab left of the
 * current one, so the current tab and a hint of where it sits are always in view (design v45). The
 * second row of sub-tabs is gone (#544 point 11): a tab's other pages are linked from its own page
 * (`TabPages`), and a page under a tab still marks that tab current.
 */
export function CrmTabs({ tabs }: { tabs: CrmTab[] }) {
  const pathname = usePathname();
  const current = currentCrmTab(tabs, pathname);
  const stripRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const strip = stripRef.current;
    const active = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!strip || !active) return;
    const start = (active.previousElementSibling as HTMLElement | null) ?? active;
    strip.scrollLeft = Math.max(0, start.offsetLeft - strip.offsetLeft - 4);
  }, [pathname]);

  return (
    <nav ref={stripRef} className="crm-tabs" aria-label="Bagian pelanggan">
      {tabs.map((tab) => (
        <Link key={tab.href} href={tab.href} aria-current={current?.tab.href === tab.href ? "page" : undefined}>
          {tab.hint ? (
            <span className="crm-tab-label">
              {tab.label}
              <small>{tab.hint}</small>
            </span>
          ) : (
            tab.label
          )}
        </Link>
      ))}
    </nav>
  );
}
