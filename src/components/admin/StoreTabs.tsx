import Link from "next/link";
import "@/app/admin/cabang.css";

export type StoreTab = "info" | "cara-pesan" | "jam" | "meja" | "kasir" | "station";

/** The store page's tabs (design cb-3). Each is a link, so a tab has its own address and Back works. */
export function StoreTabs({ slug, storeId, active }: { slug: string; storeId: string; active: StoreTab }) {
  const base = `/admin/m/${slug}/stores/${storeId}`;
  const tabs: [StoreTab, string, string][] = [
    ["info", "Info", base],
    ["cara-pesan", "Cara pesan", `${base}?tab=cara-pesan`],
    ["jam", "Jam buka", `${base}?tab=jam`],
    ["meja", "Meja & QR", `${base}/meja`],
    ["kasir", "Kasir", `${base}/devices`],
    ["station", "Station cetak", `${base}/station`],
  ];
  return (
    <nav aria-label="Bagian cabang" className="cabang-tabs admin-no-print">
      <ul>
        {tabs.map(([id, label, href]) => (
          <li key={id}>
            <Link href={href} aria-current={id === active ? "page" : undefined} scroll={false}>
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Reads `?tab=` of the store page; anything else is the Info tab. */
export function storePageTab(value: string | string[] | undefined): "info" | "cara-pesan" | "jam" {
  return value === "cara-pesan" || value === "jam" ? value : "info";
}
