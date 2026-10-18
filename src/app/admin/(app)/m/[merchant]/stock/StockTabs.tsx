import Link from "next/link";

/** The two kinds of stock Studio keeps: finished goods sold per piece, and ingredients used by recipes. */
export function StockTabs({
  slug,
  current,
  store,
  storeMissing = false,
  tabs = true,
}: {
  slug: string;
  current: "dishes" | "ingredients";
  store?: { id: string; name: string };
  /** The link asked for a store this account cannot see, so the page shows another one. */
  storeMissing?: boolean;
  /** False for a login that only marks items sold out: the tabs lead to pages it cannot open. */
  tabs?: boolean;
}) {
  const query = store ? `?store=${store.id}` : "";
  return (
    <>
      {tabs && (
        <>
      <nav aria-label="Jenis stok" className="studio-segments studio-stock-stores studio-stock-tabs">
        <Link href={`/admin/m/${slug}/stock${query}`} aria-current={current === "dishes" ? "page" : undefined}>
          <span>Barang jadi</span>
        </Link>
        <Link href={`/admin/m/${slug}/stock/ingredients${query}`} aria-current={current === "ingredients" ? "page" : undefined}>
          <span>Bahan &amp; resep</span>
        </Link>
      </nav>
      <p className="admin-muted studio-stock-kinds">
        Dua jenis stok yang terpisah: barang jadi dihitung per buah, bahan dihitung per satuan dan berkurang lewat resep.
      </p>
        </>
      )}
      {storeMissing && store && (
        <p className="studio-store-notice" role="status">
          Cabang di tautan tidak ditemukan atau tidak aktif. Yang tampil sekarang {store.name}.
        </p>
      )}
    </>
  );
}
