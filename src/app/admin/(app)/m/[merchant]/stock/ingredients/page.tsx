import Link from "next/link";
import { Wheat } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { BranchPriceForm } from "@/components/admin/BranchPriceForm";
import { IngredientFields } from "@/components/admin/IngredientFields";
import { StockEntryForm } from "@/components/admin/StockEntryForm";
import { formatQuantity, formatQuantityNumber } from "@/lib/costing/quantity";
import { formatIdr } from "@/lib/ordering/cart";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { NegativeStockNotice } from "@/components/admin/NegativeStockNotice";
import { listIngredientMovements, listIngredients, negativeStockStores, type IngredientRow } from "@/server/costing/ingredients";
import { getDb } from "@/server/db/client";
import { MOVEMENT_LABELS, STOCK_OUT_REASONS } from "@/server/menu/stock";
import { listStores } from "@/server/stores/config";
import { StockTabs } from "../StockTabs";
import { archiveIngredientAction, createIngredientAction, recordIngredientStockAction, setStorePriceAction, updateIngredientAction } from "./actions";

export const metadata = { title: "Bahan & resep · Servana Studio" };

const STATE: Record<IngredientRow["state"], { label: string; tone: string }> = {
  ok: { label: "Aman", tone: "success" },
  low: { label: "Menipis", tone: "warning" },
  out: { label: "Habis", tone: "danger" },
  negative: { label: "Minus, perlu hitung ulang", tone: "danger" },
};

export default async function IngredientsPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ store?: string }>;
}) {
  const [{ merchant: slug }, query] = await Promise.all([params, searchParams]);
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "stock.manage")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur bahan {access.merchantName}.</p>;
  }
  const db = getDb();
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  const stores = (await listStores(db, access.merchantId, access.membershipId)).filter((s) => s.isActive);
  const store = stores.find((s) => s.id === query.store) ?? stores[0];

  const header = (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Stok</p>
        <h1>Bahan &amp; resep</h1>
        <p>
          Bahan yang dipakai resep item menu. Saat pesanan masuk dapur, bahan di resepnya berkurang dari stok cabang. Harga beli
          dipakai untuk menghitung food cost. Resep diisi di halaman tiap item menu.
        </p>
      </header>
      <StockTabs slug={slug} current="ingredients" store={store} storeMissing={Boolean(query.store) && store?.id !== query.store} />
    </>
  );
  if (!store) {
    return (
      <>
        {header}
        <p className="studio-empty">Belum ada cabang aktif yang bisa Anda kelola.</p>
      </>
    );
  }

  const [rows, movements, minus] = await Promise.all([
    listIngredients(db, actor, store.id),
    listIngredientMovements(db, actor, store.id, 20),
    negativeStockStores(db, actor),
  ]);
  const record = recordIngredientStockAction.bind(null, slug);

  return (
    <>
      {header}

      <NegativeStockNotice slug={slug} stores={minus} exceptStoreId={store.id} />

      {stores.length > 1 && (
        <nav aria-label="Pilih cabang" className="studio-segments studio-stock-stores">
          {stores.map((s) => (
            <Link key={s.id} href={`/admin/m/${slug}/stock/ingredients?store=${s.id}`} aria-current={s.id === store.id ? "page" : undefined}>
              <span>{s.name}</span>
            </Link>
          ))}
        </nav>
      )}

      <details className="studio-add-sheet" open={rows.length === 0}>
        <summary className="admin-button">Tambah bahan</summary>
        <section aria-labelledby="new-ingredient-title" className="admin-panel">
          <h2 id="new-ingredient-title">Bahan baru</h2>
          <ActionForm action={createIngredientAction.bind(null, slug)} resetOnSave className="admin-form admin-form-grid">
            <IngredientFields idPrefix="new-ingredient" />
            <div className="admin-span">
              <SubmitButton>Tambah bahan</SubmitButton>
            </div>
          </ActionForm>
        </section>
      </details>

      <section aria-labelledby="ingredient-list-title">
        <h2 id="ingredient-list-title">Bahan di {store.name}</h2>
        {rows.length === 0 ? (
          <div className="studio-empty">
            <Wheat size={28} aria-hidden="true" />
            <p>Belum ada bahan. Tambahkan bahan dulu, lalu isi resep di halaman item menu.</p>
          </div>
        ) : (
          <ul className="studio-stock-list">
            {rows.map((row) => (
              <li key={row.id} className="admin-panel studio-stock-card" aria-labelledby={`ingredient-${row.id}`}>
                <div className="studio-stock-head">
                  <div>
                    <h3 id={`ingredient-${row.id}`}>{row.name}</h3>
                    <span className="studio-chip" data-tone={STATE[row.state].tone}>
                      <span className="studio-dot" aria-hidden="true" /> {STATE[row.state].label}
                    </span>
                    <p className="admin-muted studio-ingredient-meta">
                      {formatIdr(row.price.packCost)} per {formatQuantity(row.price.packQtyMilli, row.unit)}{" "}
                      <span className="studio-price-date" data-stale={row.priceStale ? "true" : undefined}>
                        {row.price.source === "store" ? "beli terakhir" : "harga merchant"}{" "}
                        {row.price.pricedAt.toLocaleDateString("id-ID", { timeZone: store.timezone, day: "numeric", month: "short" })}
                        {row.priceStale && <span className="admin-visually-hidden">, sudah lebih dari 30 hari</span>}
                      </span>
                      {" · "}
                      {row.usedIn === 0 ? "belum dipakai resep" : `dipakai resep ${row.usedIn} item menu`}
                    </p>
                  </div>
                  <p className="studio-stock-qty">
                    <strong data-state={row.state}>{formatQuantityNumber(row.onHandMilli)}</strong>
                    <span>{row.unit} tersisa</span>
                  </p>
                </div>
                <StockEntryForm
                  action={record}
                  storeId={store.id}
                  itemField="ingredientId"
                  itemId={row.id}
                  itemName={row.name}
                  onHand={formatQuantity(row.onHandMilli, row.unit)}
                  unit={row.unit}
                  price={row.price}
                  reasons={STOCK_OUT_REASONS}
                />
                <details className="admin-details">
                  <summary>Harga beli di {store.name}</summary>
                  <BranchPriceForm
                    action={setStorePriceAction.bind(null, slug, store.id, row.id)}
                    idPrefix={`branch-price-${row.id}`}
                    storeName={store.name}
                    unit={row.unit}
                    current={row.price}
                    hasStorePrice={row.price.source === "store"}
                  />
                </details>
                <details className="admin-details">
                  <summary>Ubah bahan (semua cabang)</summary>
                  <p className="admin-muted studio-stock-hint">
                    Nama, satuan, dan harga merchant berlaku di semua cabang. Cabang yang punya harga beli sendiri tetap memakai harga itu.
                  </p>
                  <ActionForm action={updateIngredientAction.bind(null, slug, row.id)} className="admin-form admin-form-grid">
                    <IngredientFields idPrefix={`ingredient-${row.id}`} value={row} />
                    <div className="admin-span">
                      <SubmitButton variant="quiet">Simpan bahan</SubmitButton>
                    </div>
                  </ActionForm>
                  <ActionForm
                    action={archiveIngredientAction.bind(null, slug, row.id)}
                    confirm={
                      row.recipeLines === 0
                        ? `Hapus ${row.name}? Bahan ini belum dipakai resep mana pun. Riwayat stoknya tetap tersimpan.`
                        : `Hapus ${row.name}? Bahan ini dikeluarkan dari ${row.recipeLines} baris resep (${row.usedIn} di antaranya item menu yang masih aktif), jadi food cost item itu ikut berubah. Riwayat stoknya tetap tersimpan.`
                    }
                  >
                    <SubmitButton variant="danger">Hapus bahan</SubmitButton>
                  </ActionForm>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="ingredient-history-title" className="admin-panel">
        <h2 id="ingredient-history-title">Riwayat terakhir</h2>
        {movements.length === 0 ? (
          <p className="admin-muted">Belum ada catatan bahan di {store.name}.</p>
        ) : (
          <div className="studio-stock-history-wrap" tabIndex={0} role="region" aria-labelledby="ingredient-history-title">
            <table className="studio-stock-history">
              <thead>
                <tr>
                  <th scope="col">Waktu</th>
                  <th scope="col">Bahan</th>
                  <th scope="col">Catatan</th>
                  <th scope="col" className="studio-stock-num">
                    Jumlah
                  </th>
                  <th scope="col" className="studio-stock-num">
                    Nilai
                  </th>
                </tr>
              </thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id}>
                    <td>
                      {m.createdAt.toLocaleString("id-ID", { timeZone: store.timezone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                    </td>
                    <td>{m.ingredientName}</td>
                    <td>
                      {MOVEMENT_LABELS[m.type] ?? m.type}
                      {m.reason && m.reason !== MOVEMENT_LABELS[m.type] ? <span className="admin-muted"> · {m.reason}</span> : null}
                      {m.byName ? <span className="admin-muted"> · {m.byName}</span> : null}
                    </td>
                    <td className="studio-stock-num" data-sign={m.qtyMilli > 0 ? "plus" : "minus"}>
                      {m.qtyMilli > 0 ? "+" : "−"}
                      {formatQuantity(Math.abs(m.qtyMilli), m.unit)}
                    </td>
                    <td className="studio-stock-num">{formatIdr(Math.abs(m.value))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
