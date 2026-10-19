"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { currentCrmTab, type CrmTab } from "@/lib/studio/crm-tabs";

/**
 * The five CRM tabs, and the current tab's own sections under them. On a phone the tabs scroll
 * sideways; the strip starts at the tab left of the current one, so the current tab and a hint of
 * where it sits are always in view (design v45). The sections wrap instead of scrolling, so none is
 * cut off or hidden past the edge of a phone (#407 persona test).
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
    <>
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
      {current && current.tab.sections.length > 0 && (
        <nav className="crm-subtabs" aria-label={current.tab.label}>
          {current.tab.sections.map((section) => (
            <Link key={section.href} href={section.href} aria-current={current.section?.href === section.href ? "page" : undefined}>
              {section.label}
            </Link>
          ))}
        </nav>
      )}
    </>
  );
}
