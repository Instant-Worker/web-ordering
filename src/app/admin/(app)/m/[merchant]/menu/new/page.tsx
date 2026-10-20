import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getGuestLook } from "@/server/brand/guest-look";
import { getDb } from "@/server/db/client";
import { dishShownAt, lastUsedCategoryId, listReusableGroups, newItemPosStatus, type NewItemPosState } from "@/server/menu/quick-add";
import { getDishDetail, getMenuOverview } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { getObjectStorage } from "@/server/storage/object-storage";
import { listStores } from "@/server/stores/config";
import { dishNotSoldStores } from "@/server/menu/not-sold";
import { notSoldSentence } from "@/lib/menu/not-sold";
import { hideQuickAddedAction, quickAddDishAction } from "../actions";
import { QuickAddForm } from "./QuickAddForm";

export const metadata = { title: "Tambah item cepat · Servana Studio" };

/** What the item's state in a store's POS means for the owner; only what the menu push records say. */
function posLine(state: NewItemPosState, provider: string, store: string): string {
  switch (state) {
    case "sent":
      return `Dikirim ke ${provider} di ${store}.`;
    case "waiting":
      return `Sedang dikirim ke ${provider} di ${store}.`;
    case "retrying":
      return `Belum terkirim ke ${provider} di ${store}, dicoba lagi otomatis.`;
    case "off":
      return `Tidak dikirim ke ${provider} di ${store}: item ini dimatikan di cabang ini.`;
    default:
      return `Belum dikirim ke ${provider} di ${store}. Kirim menu dari halaman cabang.`;
  }
}

export default async function QuickAddPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ added?: string; category?: string; toko?: string }>;
}) {
  const [{ merchant: slug }, { added, category, toko }] = await Promise.all([params, searchParams]);
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "menu.write")) {
    return <p className="admin-error">Akun Anda tidak punya izin menambah item menu {access.merchantName}.</p>;
  }
  const db = getDb();
  const menu = `/admin/m/${slug}/menu`;
  const head = (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href="/admin">Beranda</Link> / <Link href={menu}>Menu {access.merchantName}</Link> / <span>Tambah item cepat</span>
      </nav>
      <header className="studio-page-head">
        <h1>Tambah item cepat</h1>
      </header>
    </>
  );

  // After a save: the item's card with the three next steps instead of the form.
  const addedDish = added && isUuid(added) ? await getDishDetail(db, access.merchantId, added) : null;
  if (addedDish) {
    const [pos, shownAt, allStores, notSold] = await Promise.all([
      newItemPosStatus(db, access.merchantId, addedDish.id),
      dishShownAt(db, access.merchantId, addedDish.id),
      listStores(db, access.merchantId, access.membershipId),
      dishNotSoldStores(db, access.merchantId, addedDish.id, access.membershipId),
    ]);
    // With more than one branch the heading names where guests can order it (R-STU-4-04).
    const branches = allStores.filter((s) => s.isActive).length > 1 && shownAt.length > 0 ? ` ${shownAt.map((s) => s.name).join(", ")}` : "";
    // The branches that do not sell it, by name (#522 point 4): a branch added later sells it, so
    // "the other branches" would not stay true.
    const notSoldLine = branches !== "" ? notSoldSentence(notSold.map((s) => s.name)) : null;
    return (
      <>
        {head}
        <section className="admin-panel studio-quick-done" aria-labelledby="quick-done-title">
          <h2 id="quick-done-title">
            {addedDish.isActive ? `${addedDish.name} sudah tampil di menu tamu${branches}` : `${addedDish.name} disembunyikan dari menu tamu`}
          </h2>
          <p className="admin-muted">
            {addedDish.isActive
              ? notSoldLine
                ? `Tamu cabang itu bisa memesannya sekarang. ${notSoldLine}`
                : "Tamu yang membuka menu sekarang bisa memesannya."
              : "Item ini masih tersimpan. Tampilkan lagi lewat editor kapan saja."}
          </p>
          {addedDish.isActive && pos.length > 0 && (
            <ul className="studio-quick-pos">
              {pos.map((row) => (
                <li key={row.storeId} data-state={row.state}>
                  {posLine(row.state, row.provider, row.storeName)}{" "}
                  {(row.state === "not_sent" || row.state === "off") && <Link href={`/admin/m/${slug}/stores/${row.storeId}`}>Buka {row.storeName}</Link>}
                </li>
              ))}
              <li>Di menu tamu Servana, item ini sudah tampil.</li>
            </ul>
          )}
          <div className="studio-quick-done-actions">
            <Link href={shownAt.length === 1 && branches ? `${menu}/new?toko=${shownAt[0].id}` : `${menu}/new`} className="admin-button">
              Tambah item lagi
            </Link>
            <Link href={`${menu}/${addedDish.id}`} className="admin-button admin-button-quiet">
              Lengkapi di editor
            </Link>
            {addedDish.isActive && (
              <ActionForm action={hideQuickAddedAction.bind(null, slug, addedDish.id)} announceSaved={false}>
                <SubmitButton variant="quiet">Batalkan, sembunyikan lagi</SubmitButton>
              </ActionForm>
            )}
          </div>
        </section>
      </>
    );
  }

  const [overview, groups, look, lastUsed, stores] = await Promise.all([
    getMenuOverview(db, access.merchantId),
    listReusableGroups(db, access.merchantId),
    getGuestLook(db, access.merchantId),
    lastUsedCategoryId(db, access.merchantId),
    listStores(db, access.merchantId, access.membershipId).then((list) => list.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name }))),
  ]);
  return (
    <>
      {head}
      <QuickAddForm
        action={quickAddDishAction.bind(null, slug)}
        requestId={randomUUID()}
        merchantId={access.merchantId}
        merchantSlug={slug}
        look={look}
        categories={overview.categories.map((c) => ({ id: c.id, name: c.name }))}
        defaultCategoryId={category && isUuid(category) ? category : lastUsed}
        groups={groups}
        stores={stores}
        defaultStoreId={stores.find((s) => s.id === toko)?.id ?? stores[0]?.id ?? null}
        canPrice={hasPermission(access, "menu.price")}
        uploadEnabled={getObjectStorage() !== null}
      />
    </>
  );
}
