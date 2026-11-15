"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  BadgePercent,
  Boxes,
  Building2,
  CalendarClock,
  CalendarX,
  ChefHat,
  ChartColumn,
  Scale,
  ClipboardList,
  Ellipsis,
  GalleryHorizontal,
  HandCoins,
  LayoutGrid,
  Lightbulb,
  ListChecks,
  MessageSquareText,
  Palette,
  Percent,
  QrCode,
  Receipt,
  RotateCcw,
  ScanSearch,
  ShieldCheck,
  SlidersHorizontal,
  Store,
  Sun,
  TrendingUp,
  UserCog,
  UserSearch,
  Users,
  UtensilsCrossed,
  Wallet,
  X,
  Sparkles,
} from "lucide-react";
import { currentNavHref, type StudioNavGroup, type StudioNavGroupIcon, type StudioNavIcon, type StudioNavItem } from "@/lib/studio/nav";

export type { StudioNavGroup, StudioNavItem } from "@/lib/studio/nav";

const ICONS: Record<StudioNavIcon, typeof Store> = {
  home: LayoutGrid,
  orders: ListChecks,
  kitchen: ChefHat,
  reservations: CalendarClock,
  closures: CalendarX,
  menu: UtensilsCrossed,
  stock: Boxes,
  banners: GalleryHorizontal,
  promotions: BadgePercent,
  suggestions: Lightbulb,
  agent: Sparkles,
  stores: Store,
  qr: QrCode,
  forms: ClipboardList,
  reports: ChartColumn,
  reconcile: Scale,
  profit: TrendingUp,
  costs: HandCoins,
  payments: Wallet,
  refunds: RotateCcw,
  charges: Percent,
  crm: Users,
  brand: Palette,
  receipt: Receipt,
  staff: UserCog,
  settings: SlidersHorizontal,
  anomalies: ScanSearch,
  summary: MessageSquareText,
  merchants: Building2,
  admins: ShieldCheck,
  people: UserSearch,
  activity: Activity,
};

const GROUP_ICONS: Record<StudioNavGroupIcon, typeof Store> = {
  today: Sun,
  menu: UtensilsCrossed,
  stores: Store,
  money: Wallet,
  more: Ellipsis,
};

/** A count shown on a section; screen readers hear it as part of the link's name ("Refund menunggu, 3 menunggu"). */
function Badge({ count }: { count?: number }) {
  if (!count) return null;
  return (
    <>
      <span className="studio-nav-badge" aria-hidden="true">{count > 99 ? "99+" : count}</span>
      <span className="admin-visually-hidden">, {count} menunggu</span>
    </>
  );
}

function NavList({
  items,
  currentHref,
  labelledBy,
  onNavigate,
}: {
  items: StudioNavItem[];
  currentHref?: string;
  labelledBy?: string;
  onNavigate?: () => void;
}) {
  return (
    <ul aria-labelledby={labelledBy}>
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        return (
          <li key={item.href}>
            <Link href={item.href} aria-current={item.href === currentHref ? "page" : undefined} onClick={onNavigate}>
              <Icon size={18} aria-hidden="true" />
              {item.label}
              {item.tag ? <span className="studio-nav-tag">{item.tag}</span> : null}
              <Badge count={item.badge} />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The phone's bottom bar: one button per group, opening a sheet with the group's sections. A group
 * with one section is a plain link, so it stays one tap.
 */
function TabBar({ groups, currentHref }: { groups: StudioNavGroup[]; currentHref?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const group = groups.find((g) => g.id === open);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (group && !dialog.open) dialog.showModal();
    if (!group && dialog.open) dialog.close();
  }, [group]);

  return (
    <>
      <div className="studio-tabbar">
        <ul>
          {groups.map((g) => {
            const Icon = GROUP_ICONS[g.icon];
            const current = g.items.some((item) => item.href === currentHref);
            if (g.items.length === 1) {
              return (
                <li key={g.id}>
                  <Link href={g.items[0].href} aria-current={current ? "page" : undefined} data-current={current || undefined}>
                    <Icon size={22} aria-hidden="true" />
                    <span>{g.label}</span>
                    <Badge count={g.badge} />
                  </Link>
                </li>
              );
            }
            return (
              <li key={g.id}>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={open === g.id}
                  data-current={current || undefined}
                  onClick={() => setOpen(g.id)}
                >
                  <Icon size={22} aria-hidden="true" />
                  <span>{g.label}</span>
                  <Badge count={g.badge} />
                  {current && <span className="admin-visually-hidden"> (halaman ini)</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <dialog
        ref={dialogRef}
        className="studio-nav-sheet"
        aria-label={group?.label ?? "Bagian"}
        onClose={() => setOpen(null)}
        // A tap on the dimmed area outside the sheet lands on the dialog itself.
        onClick={(event) => {
          if (event.target === event.currentTarget) setOpen(null);
        }}
      >
        {group && (
          <div className="studio-nav-sheet-body">
            <header>
              <h2>{group.label}</h2>
              <button type="button" className="studio-nav-sheet-close" onClick={() => setOpen(null)} aria-label="Tutup">
                <X size={20} aria-hidden="true" />
              </button>
            </header>
            {/* Following a link closes the sheet. */}
            <NavList items={group.items} currentHref={currentHref} onNavigate={() => setOpen(null)} />
          </div>
        )}
      </dialog>
    </>
  );
}

/**
 * The merchant's sections. With groups (Studio) it is a grouped sidebar on a wide screen and a bottom
 * bar on a phone; with a flat list (the platform console) it is one column, or one scrolling row on
 * a phone. The current section is marked for screen readers and gets the indicator.
 */
export function StudioNav({
  merchantName,
  logoUrl,
  roleName,
  items,
  groups,
  switcher,
  label = "Bagian Studio",
}: {
  merchantName: string;
  logoUrl: string | null;
  roleName: string;
  items?: StudioNavItem[];
  groups?: StudioNavGroup[];
  /** Shown under the merchant's name: the merchant and store switcher. */
  switcher?: ReactNode;
  label?: string;
}) {
  const pathname = usePathname();
  const all = groups ? groups.flatMap((g) => g.items) : (items ?? []);
  const currentHref = currentNavHref(all, pathname);
  const flatRef = useRef<HTMLDivElement>(null);
  // On a phone the flat list is one scrolling row; bring the current section into view after each navigation.
  useEffect(() => {
    const list = flatRef.current?.querySelector("ul");
    const current = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !current || list.scrollWidth <= list.clientWidth) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const left = current.offsetLeft - (list.clientWidth - current.offsetWidth) / 2;
    list.scrollTo({ left: Math.max(0, left), behavior: reduce ? "auto" : "smooth" });
  }, [pathname]);

  return (
    <nav className="studio-nav" aria-label={label} data-grouped={groups ? "true" : undefined}>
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
      {groups ? (
        <>
          <div className="studio-nav-groups">
            {groups.map((g) => (
              <div key={g.id} className="studio-nav-group">
                <h2 id={`studio-nav-${g.id}`}>{g.label}</h2>
                <NavList items={g.items} currentHref={currentHref} labelledBy={`studio-nav-${g.id}`} />
              </div>
            ))}
          </div>
          <TabBar groups={groups} currentHref={currentHref} />
        </>
      ) : (
        <div ref={flatRef} className="studio-nav-flat">
          <NavList items={all} currentHref={currentHref} />
        </div>
      )}
    </nav>
  );
}
