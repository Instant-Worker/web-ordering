import Link from "next/link";

/**
 * Branches where an ingredient is below zero (#455, R-STU-6-12): sales took more than was recorded,
 * so someone should count the shelf. Shown on Home and the Stock pages, so an owner with several
 * branches sees it without opening each branch's ingredient page. `exceptStoreId` is the branch the
 * page already shows, whose own list says it.
 */
export function NegativeStockNotice({
  slug,
  stores,
  exceptStoreId,
}: {
  slug: string;
  stores: { storeId: string; storeName: string; count: number }[];
  exceptStoreId?: string;
}) {
  const shown = stores.filter((store) => store.storeId !== exceptStoreId);
  if (shown.length === 0) return null;
  return (
    <div className="admin-warning" role="note">
      <p>
        {exceptStoreId ? "Cabang lain juga punya stok bahan minus" : "Stok bahan minus"}: penjualan memakai lebih banyak dari yang tercatat, jadi
        perlu hitung ulang.
      </p>
      <ul>
        {shown.map((store) => (
          <li key={store.storeId}>
            <Link href={`/admin/m/${slug}/stock/ingredients?store=${store.storeId}`}>
              {store.storeName}: {store.count} bahan
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
