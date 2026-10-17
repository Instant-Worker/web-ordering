import Link from "next/link";

/** The two kinds of stock Studio keeps: finished goods sold per piece, and ingredients used by recipes. */
export function StockTabs({ slug, current, store }: { slug: string; current: "dishes" | "ingredients"; store?: string }) {
  const query = store ? `?store=${store}` : "";
  return (
    <nav aria-label="Jenis stok" className="studio-segments studio-stock-stores studio-stock-tabs">
      <Link href={`/admin/m/${slug}/stock${query}`} aria-current={current === "dishes" ? "page" : undefined}>
        <span>Barang jadi</span>
      </Link>
      <Link href={`/admin/m/${slug}/stock/ingredients${query}`} aria-current={current === "ingredients" ? "page" : undefined}>
        <span>Bahan &amp; resep</span>
      </Link>
    </nav>
  );
}
