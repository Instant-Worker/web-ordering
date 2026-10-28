/**
 * The five sections of Studio's Pelanggan page (#400, spec §4): Ringkasan, Daftar pelanggan,
 * Poin & hadiah, Kirim pesan, Penilaian tamu. Each tab owns some of the older pages, which stay at
 * their addresses; the tab stays marked on them, and its own page links to the others (#544).
 */

export interface CrmSection {
  href: string;
  label: string;
}

export interface CrmTab {
  href: string;
  label: string;
  /** A second line under the label, for a tab whose name alone hides how it works (#407 persona test). */
  hint?: string;
  /** Pages the tab owns. The first is the tab's own page. Empty for a tab with one page. */
  sections: CrmSection[];
}

/** The rules-and-rewards tab's name (PM CRM on #604): "Stempel & hadiah" for a stamp card; the address stays /program. */
export function programTabLabel(mode: string = "points"): string {
  return mode === "stamps" ? "Stempel & hadiah" : "Poin & hadiah";
}

/** The tabs; a stamp programme (#405) names its rules and history in stempel (#557 QA S4). */
export function crmTabs(base: string, mode: string = "points"): CrmTab[] {
  const unit = mode === "stamps" ? "stempel" : "poin";
  return [
    { href: base, label: "Ringkasan", sections: [] },
    {
      href: `${base}/customers`,
      label: "Daftar pelanggan",
      sections: [
        { href: `${base}/customers`, label: "Pelanggan" },
        // Both reports sit under one tab, linked from Daftar pelanggan (review of #407, #544).
        { href: `${base}/reports`, label: "Laporan pelanggan" },
        { href: `${base}/reports/points`, label: `Riwayat ${unit}` },
      ],
    },
    {
      href: `${base}/program`,
      label: programTabLabel(mode),
      sections: [
        { href: `${base}/program`, label: `Aturan ${unit}` },
        { href: `${base}/vouchers`, label: "Voucher" },
        { href: `${base}/win-campaigns`, label: "Kartu gosok & hadiah" },
      ],
    },
    {
      href: `${base}/messages`,
      label: "Kirim pesan",
      // An owner who thinks "kirim WA" did not find WhatsApp anywhere on the CRM path (#407 persona test);
      // promos go by email too since ADR-082 (QA N2 on #673).
      hint: "lewat WhatsApp & email",
      sections: [
        { href: `${base}/messages`, label: "Pesan" },
        { href: `${base}/segments`, label: "Kelompok pelanggan" },
      ],
    },
    { href: `${base}/feedback`, label: "Penilaian tamu", sections: [] },
  ];
}

const under = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/**
 * The tab and section a page sits under: the longest address that is the path or a parent of it.
 * Ringkasan matches only itself, since every CRM page sits below its address, and
 * `/reports/points` is Riwayat poin, not Laporan pelanggan at its parent.
 */
export function currentCrmTab(tabs: readonly CrmTab[], pathname: string): { tab: CrmTab; section: CrmSection | null } | null {
  let best: { tab: CrmTab; section: CrmSection | null; length: number } | null = null;
  for (const [index, tab] of tabs.entries()) {
    const candidates = tab.sections.length ? tab.sections : [{ href: tab.href, label: tab.label }];
    for (const section of candidates) {
      const hit = index === 0 ? pathname === section.href : under(pathname, section.href);
      if (hit && (!best || section.href.length > best.length)) {
        best = { tab, section: tab.sections.length ? section : null, length: section.href.length };
      }
    }
  }
  return best ? { tab: best.tab, section: best.section } : null;
}
