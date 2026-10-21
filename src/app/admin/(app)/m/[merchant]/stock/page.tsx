import Link from "next/link";
import { Boxes } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { SoldOutSwitch } from "@/components/admin/SoldOutSwitch";
import { StockEntryForm } from "@/components/admin/StockEntryForm";
import { soldOutEmptyText } from "@/lib/studio/soldout";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getMenuOverview } from "@/server/menu/service";
import {
  MOVEMENT_LABELS,
  STOCK_OUT_REASONS,
  listStockMovements,
  listStoreStock,
  type StockRow,
} from "@/server/menu/stock";
import { stockPageAccess } from "@/server/menu/stock-access";
import { listStoreItemAvailability, type StoreItemAvailability } from "@/server/menu/store-prices";
import { listStores } from "@/server/stores/config";
import { NegativeStockNotice } from "@/components/admin/NegativeStockNotice";
import { negativeStockStores } from "@/server/costing/ingredients";
import { recordStockAction, saveStockSettingsAction, setSoldOutAction, setTrackStockAction, startTrackingAction } from "./actions";
import { StockTabs } from "./StockTabs";
import { NOT_SOLD_HERE } from "@/lib/menu/not-sold";

export const metadata = { title: "Stok · Servana Studio" };

const STATE: Record<StockRow["state"], { label: string; tone: string }> = {
  ok: { label: "Aman", tone: "success" },
  low: { label: "Menipis", tone: "warning" },
  out: { label: "Habis, tamu tidak bisa memesan", tone: "danger" },
  // #421: not "Habis"; the branch does not sell the item, so guests there do not see it.
  not_sold: { label: NOT_SOLD_HERE, tone: "neutral" },
};

const pcs = (n: number) => n.toLocaleString("id-ID", { maximumFractionDigits: 3 });

export default async function StockPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ store?: string }>;
}) {
  const [{ merchant: slug }, query] = await Promise.all([params, searchParams]);
  const { access } = await requireMerchant(slug);
  const can = stockPageAccess(access);
  if (!can) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur stok {access.merchantName}.</p>;
  }
  const db = getDb();
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  const stores = (await listStores(db, access.merchantId, access.membershipId)).filter((s) => s.isActive);
  const store = stores.find((s) => s.id === query.store) ?? stores[0];

  const header = (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Stok</p>
        <h1>{can.stock ? "Stok barang jadi" : "Tandai menu habis"}</h1>
        {can.stock ? (
          <p>
            Untuk menu yang dijual per buah, misalnya minuman kaleng atau roti. Setiap penjualan mengurangi stok otomatis. Di sini
            Anda mencatat barang datang, barang keluar, dan hasil hitung rak.
          </p>
        ) : (
          <p>Saat menu habis, tandai di sini supaya tamu tidak bisa memesannya. Matikan lagi saat sudah tersedia.</p>
        )}
      </header>
      <StockTabs
        slug={slug}
        current="dishes"
        store={store}
        storeMissing={Boolean(query.store) && store?.id !== query.store}
        tabs={can.stock}
      />
    </>
  );
  if (!store) {
    return (
      <>
        {header}
        <p className="studio-empty">Belum ada toko aktif yang bisa Anda kelola.</p>
      </>
    );
  }

  const storeNav = stores.length > 1 && (
    <nav aria-label="Pilih toko" className="studio-segments studio-stock-stores">
      {stores.map((s) => (
        <Link key={s.id} href={`/admin/m/${slug}/stock?store=${s.id}`} aria-current={s.id === store.id ? "page" : undefined}>
          <span>{s.name}</span>
        </Link>
      ))}
    </nav>
  );
  const canAvailability = hasPermission(access, "menu.availability");

  // `menu.availability` without `stock.manage` (Kasir, Dapur): only the "Habis" switches.
  if (!can.stock) {
    const availability = await listStoreItemAvailability(db, actor, store.id);
    return (
      <>
        {header}
        {storeNav}
        <SoldOutSection slug={slug} store={store} items={availability} canAvailability={canAvailability} />
      </>
    );
  }

  const [rows, movements, menu, availability, minus] = await Promise.all([
    listStoreStock(db, actor, store.id),
    listStockMovements(db, actor, store.id, { limit: 20 }),
    getMenuOverview(db, access.merchantId),
    listStoreItemAvailability(db, actor, store.id),
    negativeStockStores(db, actor),
  ]);
  const tracked = new Set(rows.map((r) => r.dishId));
  const seen = new Set<string>();
  const untracked = [...menu.categories.flatMap((c) => c.dishes), ...menu.uncategorized].filter((d) => {
    if (tracked.has(d.id) || seen.has(d.id) || d.kind !== "item") return false;
    seen.add(d.id);
    return true;
  });
  const record = recordStockAction.bind(null, slug);
  const settings = saveStockSettingsAction.bind(null, slug);
  const stopTracking = (row: { dishId: string; name: string }) => (
    <ActionForm
      action={setTrackStockAction.bind(null, slug, row.dishId)}
      confirm={`Berhenti menghitung stok ${row.name}? Riwayatnya tetap tersimpan.`}
    >
      <SubmitButton variant="quiet">Berhenti menghitung stok</SubmitButton>
    </ActionForm>
  );

  return (
    <>
      {header}

      <NegativeStockNotice slug={slug} stores={minus} />

      {storeNav}

      <section aria-labelledby="stock-list-title">
        <h2 id="stock-list-title">Stok di {store.name}</h2>
        {rows.length === 0 ? (
          <div className="studio-empty">
            <Boxes size={28} aria-hidden="true" />
            <p>Belum ada menu yang dihitung stoknya. Pilih menunya di bawah.</p>
          </div>
        ) : (
          <ul className="studio-stock-list">
            {rows.map((row) => (
              <li key={row.dishId} className="admin-panel studio-stock-card" aria-labelledby={`stock-${row.dishId}`}>
                <div className="studio-stock-head">
                  <div>
                    <h3 id={`stock-${row.dishId}`}>{row.name}</h3>
                    <span className="studio-chip" data-tone={STATE[row.state].tone}>
                      <span className="studio-dot" aria-hidden="true" /> {STATE[row.state].label}
                    </span>
                  </div>
                  {/* Not sold here: the chip says so; no count and no stock to record (Hermes on #533). */}
                  {row.state !== "not_sold" && (
                    <p className="studio-stock-qty">
                      <strong>{pcs(row.qtyOnHand)}</strong>
                      <span>tersisa</span>
                    </p>
                  )}
                </div>
                {row.state !== "not_sold" && (
                  <StockEntryForm
                    action={record}
                    storeId={store.id}
                    itemId={row.dishId}
                    itemName={row.name}
                    onHand={row.qtyOnHand}
                    reasons={STOCK_OUT_REASONS}
                  />
                )}
                {/* Not sold here (#561): no warning or auto sold-out to set; only stopping the count stays. */}
                {row.state === "not_sold" ? (
                  stopTracking(row)
                ) : (
                  <details className="admin-details">
                    <summary>Peringatan dan habis otomatis</summary>
                    <ActionForm action={settings} className="admin-form admin-form-grid">
                      <input type="hidden" name="storeId" value={store.id} />
                      <input type="hidden" name="dishId" value={row.dishId} />
                      <label htmlFor={`low-${row.dishId}`}>Beri tanda menipis saat sisa</label>
                      <input
                        id={`low-${row.dishId}`}
                        name="lowStockAt"
                        inputMode="numeric"
                        defaultValue={row.lowStockAt === null ? "" : String(row.lowStockAt)}
                        placeholder="Contoh: 5"
                      />
                      <label className="admin-check admin-span">
                        <input type="checkbox" name="autoSoldOut" defaultChecked={row.autoSoldOut} /> Tandai habis di menu tamu saat stok 0
                      </label>
                      <div className="admin-span">
                        <SubmitButton variant="quiet">Simpan pengaturan</SubmitButton>
                      </div>
                    </ActionForm>
                    {stopTracking(row)}
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <SoldOutSection slug={slug} store={store} items={availability} canAvailability={canAvailability} />

      {untracked.length > 0 && (
        <section aria-labelledby="stock-start-title" className="admin-panel">
          <h2 id="stock-start-title">Mulai hitung stok</h2>
          <p className="admin-muted">
            Pilih menu yang dijual per buah. Stok awalnya 0, jadi menu ini langsung tampil habis sampai Anda mencatat stok masuk.
          </p>
          <ActionForm action={startTrackingAction.bind(null, slug)} className="admin-form">
            <fieldset className="studio-stock-pick">
              <legend className="admin-visually-hidden">Menu yang mau dihitung stoknya</legend>
              {untracked.map((dish) => (
                <label key={dish.id} className="admin-check">
                  <input type="checkbox" name="dishId" value={dish.id} /> {dish.name}
                </label>
              ))}
            </fieldset>
            <div>
              <SubmitButton variant="quiet">Hitung stok menu terpilih</SubmitButton>
            </div>
          </ActionForm>
        </section>
      )}

      <section aria-labelledby="stock-history-title" className="admin-panel">
        <h2 id="stock-history-title">Riwayat terakhir</h2>
        {movements.length === 0 ? (
          <p className="admin-muted">Belum ada catatan stok di {store.name}.</p>
        ) : (
          <div className="studio-stock-history-wrap" tabIndex={0} role="region" aria-labelledby="stock-history-title">
            <table className="studio-stock-history">
              <thead>
                <tr>
                  <th scope="col">Waktu</th>
                  <th scope="col">Menu</th>
                  <th scope="col">Catatan</th>
                  <th scope="col" className="studio-stock-num">
                    Jumlah
                  </th>
                </tr>
              </thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id}>
                    <td>
                      {m.createdAt.toLocaleString("id-ID", {
                        timeZone: store.timezone,
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td>{m.dishName}</td>
                    <td>
                      {MOVEMENT_LABELS[m.type] ?? m.type}
                      {m.reason && m.reason !== MOVEMENT_LABELS[m.type] ? <span className="admin-muted"> · {m.reason}</span> : null}
                      {m.byName ? <span className="admin-muted"> · {m.byName}</span> : null}
                    </td>
                    <td className="studio-stock-num" data-sign={m.qty > 0 ? "plus" : "minus"}>
                      {m.qty > 0 ? "+" : "−"}
                      {pcs(Math.abs(m.qty))}
                    </td>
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

/** One "Habis" switch per active item of the store (#188), sold-out items first. */
function SoldOutSection({
  slug,
  store,
  items,
  canAvailability,
}: {
  slug: string;
  store: { id: string; name: string; channels: readonly string[] };
  items: readonly StoreItemAvailability[];
  canAvailability: boolean;
}) {
  // Empty for two reasons, said apart for both the Kasir view and the stock.manage view (review of #280).
  // Only the sentence: a "Tandai habis" heading would promise switches that are not there (review of #286).
  if (items.length === 0) return <p className="studio-empty">{soldOutEmptyText(store.name, store.channels.length)}</p>;
  const soldOutFirst = [...items].sort((a, b) => Number(b.soldOut) - Number(a.soldOut) || a.name.localeCompare(b.name, "id"));
  return (
    <section aria-labelledby="stock-soldout-title" className="admin-panel">
      <h2 id="stock-soldout-title">Tandai habis di {store.name}</h2>
      <p className="admin-muted">
        {canAvailability
          ? "Tamu tidak bisa memesan item yang habis, di semua cara pesan cabang ini. Matikan lagi saat sudah tersedia."
          : "Akun Anda tidak punya izin mengubah ketersediaan menu. Minta pemilik atau manajer menandai item yang habis."}
      </p>
      <ul className="studio-soldout-list">
        {soldOutFirst.map((item) => (
          <li key={item.dishId}>
            <SoldOutSwitch
              action={setSoldOutAction.bind(null, slug)}
              storeId={store.id}
              dishId={item.dishId}
              name={item.name}
              soldOut={item.soldOut}
              mixed={item.mixed}
              disabled={!canAvailability}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
