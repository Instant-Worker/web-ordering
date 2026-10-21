import Link from "next/link";
import { crmTabs } from "@/lib/studio/crm-tabs";

/**
 * A tab's other pages, on the tab's own page (#544 point 11). They used to be a second row of tabs;
 * now they are one quiet line of links, so no page under a tab is left without a way in.
 */
/** `mode` names the history link in stempel for a stamp programme (#579 item 2). */
export function TabPages({ crmBase, tabHref, mode }: { crmBase: string; tabHref: string; mode?: string }) {
  const tab = crmTabs(crmBase, mode).find((t) => t.href === tabHref);
  const others = tab?.sections.filter((s) => s.href !== tabHref) ?? [];
  if (!tab || !others.length) return null;
  return (
    <nav className="crm-tab-pages" aria-label={`Halaman lain di ${tab.label}`}>
      <span className="admin-muted">Lihat juga:</span>
      {others.map((section) => (
        <Link key={section.href} href={section.href}>
          {section.label}
        </Link>
      ))}
    </nav>
  );
}
