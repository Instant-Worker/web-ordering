/**
 * Studio's sections for one staff member, in the five groups of the approved design (#188): what
 * happens today, the menu, the stores, the money, and the rest. Only the sections their permissions
 * open are listed, and a group with none is left out.
 */

export type StudioNavIcon =
  | "home"
  | "orders"
  | "kitchen"
  | "reservations"
  | "closures"
  | "menu"
  | "stock"
  | "banners"
  | "promotions"
  | "suggestions"
  | "stores"
  | "qr"
  | "forms"
  | "reports"
  | "reconcile"
  | "profit"
  | "costs"
  | "payments"
  | "refunds"
  | "charges"
  | "crm"
  | "brand"
  | "receipt"
  | "staff"
  | "settings"
  | "anomalies"
  | "summary"
  | "merchants"
  | "admins"
  | "people"
  | "activity"
  | "agent";

export type StudioNavGroupIcon = "today" | "menu" | "stores" | "money" | "more";

export interface StudioNavItem {
  href: string;
  label: string;
  icon: StudioNavIcon;
  /** How many things wait there, shown as a count (only when above zero). */
  badge?: number;
  /** A short word beside the label, for something new ("Baru"). Read as part of the link's name. */
  tag?: string;
}

export interface StudioNavGroup {
  id: string;
  label: string;
  icon: StudioNavGroupIcon;
  items: StudioNavItem[];
  /** The sum of its items' badges, for the phone's tab bar button, which hides the items. */
  badge?: number;
}

type Entry = StudioNavItem & { when: boolean };

/**
 * `can` answers whether the signed-in staff member holds a permission code. `allow` carries what a
 * permission alone does not decide: `summary` is the WhatsApp daily summary, which also needs reach
 * over every store (ADR-054, `summaryAllowed`); `stock` is the Stok page, which `menu.availability`
 * alone also opens for its "Habis" switches (`stockPageAccess`, review of #205); `pendingRefunds` is the
 * count of refunds waiting in the staff member's stores (`countPendingRefunds`), listed under "Hari ini"
 * as "Refund menunggu" while any wait, for staff with `payment.config` who can act on them (#366).
 */
export function studioNavGroups(
  base: string,
  can: (permission: string) => boolean,
  allow: { summary?: boolean; stock?: boolean; pendingRefunds?: number; agent?: boolean } = {},
): StudioNavGroup[] {
  const reports = can("report.read");
  const stores = can("store.read");
  const refunds = can("payment.config") ? (allow.pendingRefunds ?? 0) : 0;
  const groups: { id: string; label: string; icon: StudioNavGroupIcon; entries: Entry[] }[] = [
    {
      id: "today",
      label: "Hari ini",
      icon: "today",
      entries: [
        // The home page shows sales; without `report.read` it only sends the visitor on.
        { href: base, label: "Ringkasan", icon: "home", when: reports },
        // The agent gallery (AGT-11); `allow.agent` is the layout's own check: agent switched on and the staff member may ask it.
        { href: `${base}/agent`, label: "Agen", icon: "agent", tag: "Baru", when: Boolean(allow.agent) },
        { href: `${base}/ringkasan-harian`, label: "Ringkasan WA", icon: "summary", when: reports && Boolean(allow.summary) },
        { href: `${base}/orders`, label: "Pesanan", icon: "orders", when: reports },
        { href: `${base}/kds`, label: "Dapur", icon: "kitchen", when: can("order.kitchen") || can("payment.take") },
        // Moved up from Lainnya: on a 1366x768 laptop it sat below the fold of the side menu, and its
        // promo, birthday and review tasks are daily ones (#407 persona test).
        { href: `${base}/crm`, label: "Pelanggan", icon: "crm", when: can("crm.read") },
        { href: `${base}/reservations`, label: "Reservasi", icon: "reservations", when: stores },
        { href: `${base}/closures`, label: "Tutup sementara", icon: "closures", when: stores },
        // The list itself is a section of Pembayaran; the entry is here so a waiting refund is seen today.
        { href: `${base}/payments#judul-refund`, label: "Refund menunggu", icon: "refunds", when: refunds > 0, badge: refunds },
      ],
    },
    {
      id: "menu",
      label: "Menu",
      icon: "menu",
      entries: [
        { href: `${base}/menu`, label: "Menu", icon: "menu", when: can("menu.read") },
        { href: `${base}/stock`, label: "Stok", icon: "stock", when: can("stock.manage") || Boolean(allow.stock) },
        { href: `${base}/banners`, label: "Banner", icon: "banners", when: can("menu.read") },
        { href: `${base}/promotions`, label: "Promo", icon: "promotions", when: can("promotion.manage") },
        // Offer rules shown to guests ("tawarkan croissant saat ada kopi"); moved here from Pelanggan (#400).
        { href: `${base}/saran-tambahan`, label: "Saran tambahan", icon: "suggestions", when: can("crm.read") },
      ],
    },
    {
      id: "stores",
      label: "Cabang",
      icon: "stores",
      entries: [
        { href: `${base}/stores`, label: "Cabang", icon: "stores", when: stores },
        // The QR page asks for `store.read`, like the rest of this group (review of #204).
        { href: `${base}/qr`, label: "Meja & QR", icon: "qr", when: stores },
        { href: `${base}/forms`, label: "Form pesanan", icon: "forms", when: stores },
      ],
    },
    {
      id: "money",
      label: "Uang",
      icon: "money",
      entries: [
        { href: `${base}/sales`, label: "Laporan", icon: "reports", when: reports },
        { href: `${base}/pb1`, label: "Laporan PB1", icon: "reports", when: reports },
        { href: `${base}/reconciliation`, label: "Rekonsiliasi", icon: "reconcile", when: can("recon.read") },
        { href: `${base}/profit`, label: "Laba rugi", icon: "profit", when: reports },
        { href: `${base}/costs`, label: "Biaya operasional", icon: "costs", when: reports && can("expense.manage") },
        { href: `${base}/anomalies`, label: "Shift kasir", icon: "anomalies", when: reports },
        { href: `${base}/payments`, label: "Pembayaran", icon: "payments", when: can("payment.config") },
        { href: `${base}/charges`, label: "Pajak & biaya", icon: "charges", when: can("charge.config") },
      ],
    },
    {
      id: "more",
      label: "Lainnya",
      icon: "more",
      entries: [
        // As the pages: `brand.manage` edits, `store.read` may look.
        { href: `${base}/brand`, label: "Brand", icon: "brand", when: can("brand.manage") || stores },
        { href: `${base}/receipt`, label: "Struk", icon: "receipt", when: can("brand.manage") || stores },
        { href: `${base}/kak-servi`, label: "Kak Servi", icon: "summary", when: can("wa_order.manage") },
        { href: `${base}/staff`, label: "Staf & izin", icon: "staff", when: can("staff.manage") },
        { href: `${base}/settings`, label: "Pengaturan", icon: "settings", when: stores },
      ],
    },
  ];
  return groups
    .map(({ entries, ...group }) => {
      const items: StudioNavItem[] = entries.filter((e) => e.when).map((e) => ({ href: e.href, label: e.label, icon: e.icon, ...(e.tag ? { tag: e.tag } : {}), ...(e.badge ? { badge: e.badge } : {}) }));
      const badge = items.reduce((sum, item) => sum + (item.badge ?? 0), 0);
      return { ...group, items, ...(badge > 0 ? { badge } : {}) };
    })
    .filter((group) => group.items.length > 0);
}

/**
 * The item the page sits under: the longest address that is the path or a parent of it. Ringkasan
 * (the merchant's home) is current only on itself, since every Studio page sits below its address:
 * pages outside the nav, such as /setup, mark nothing.
 */
export function currentNavHref(items: readonly StudioNavItem[], pathname: string): string | undefined {
  return items
    .filter((item) => pathname === item.href || (item.icon !== "home" && pathname.startsWith(`${item.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
}

/**
 * Where the merchant's address sends staff who may not read sales, so the home page never sends them
 * to a page that sends them back (#548). Menu and stores keep their old priority; anyone else lands on
 * the first page the nav lists for them, such as Pelanggan for a role with only CRM permissions. Null
 * when their permissions open no page at all.
 */
export function studioLandingHref(base: string, can: (permission: string) => boolean): string | null {
  if (can("menu.read")) return `${base}/menu`;
  if (can("store.read")) return `${base}/stores`;
  for (const group of studioNavGroups(base, can)) {
    const item = group.items.find((i) => i.href !== base);
    if (item) return item.href;
  }
  return null;
}
