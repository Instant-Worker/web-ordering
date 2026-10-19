/**
 * Studio's sections for one staff member, in the five groups of the approved design (#188): what
 * happens today, the menu, the stores, the money, and the rest. Only the sections their permissions
 * open are listed, and a group with none is left out.
 */

export type StudioNavIcon =
  | "home"
  | "orders"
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
  | "profit"
  | "costs"
  | "payments"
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
  | "activity";

export type StudioNavGroupIcon = "today" | "menu" | "stores" | "money" | "more";

export interface StudioNavItem {
  href: string;
  label: string;
  icon: StudioNavIcon;
}

export interface StudioNavGroup {
  id: string;
  label: string;
  icon: StudioNavGroupIcon;
  items: StudioNavItem[];
}

type Entry = StudioNavItem & { when: boolean };

/**
 * `can` answers whether the signed-in staff member holds a permission code. `allow` carries what a
 * permission alone does not decide: `summary` is the WhatsApp daily summary, which also needs reach
 * over every store (ADR-054, `summaryAllowed`); `stock` is the Stok page, which `menu.availability`
 * alone also opens for its "Habis" switches (`stockPageAccess`, review of #205).
 */
export function studioNavGroups(
  base: string,
  can: (permission: string) => boolean,
  allow: { summary?: boolean; stock?: boolean } = {},
): StudioNavGroup[] {
  const reports = can("report.read");
  const stores = can("store.read");
  const groups: { id: string; label: string; icon: StudioNavGroupIcon; entries: Entry[] }[] = [
    {
      id: "today",
      label: "Hari ini",
      icon: "today",
      entries: [
        // The home page shows sales; without `report.read` it only sends the visitor on.
        { href: base, label: "Ringkasan", icon: "home", when: reports },
        { href: `${base}/ringkasan-harian`, label: "Ringkasan WA", icon: "summary", when: reports && Boolean(allow.summary) },
        { href: `${base}/orders`, label: "Pesanan", icon: "orders", when: reports },
        // Moved up from Lainnya: on a 1366x768 laptop it sat below the fold of the side menu, and its
        // promo, birthday and review tasks are daily ones (#407 persona test).
        { href: `${base}/crm`, label: "Pelanggan", icon: "crm", when: can("crm.read") },
        { href: `${base}/reservations`, label: "Reservasi", icon: "reservations", when: stores },
        { href: `${base}/closures`, label: "Tutup sementara", icon: "closures", when: stores },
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
        { href: `${base}/staff`, label: "Staf & izin", icon: "staff", when: can("staff.manage") },
        { href: `${base}/settings`, label: "Pengaturan", icon: "settings", when: stores },
      ],
    },
  ];
  return groups
    .map(({ entries, ...group }) => ({ ...group, items: entries.filter((e) => e.when).map((e) => ({ href: e.href, label: e.label, icon: e.icon })) }))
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
