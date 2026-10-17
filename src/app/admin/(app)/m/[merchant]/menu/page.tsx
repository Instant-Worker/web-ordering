import Link from "next/link";
import { CalendarClock, ImageUp, Plus, Tags } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { foodCostShare, formatShare } from "@/lib/costing/quantity";
import { formatIdr } from "@/lib/ordering/cart";
import { dishFoodCosts, type DishFoodCost } from "@/server/costing/report";
import { costStore } from "@/server/costing/ingredients";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getMenuOverview, type DishSummary } from "@/server/menu/service";
import {
  createCategoryAction,
  createDishAction,
  deleteCategoryAction,
  moveCategoryAction,
  renameCategoryAction,
} from "./actions";

export const metadata = { title: "Menu · Servana Studio" };

/**
 * The dish's food cost by its recipe (ADR-051): a share of the price for a dish, rupiah for a
 * customization dish. Undefined hides it (no permission, or the merchant keeps no recipes yet);
 * null marks a dish without a recipe, which never reads as 0%.
 */
function FoodCostBadge({ dish, cost }: { dish: DishSummary; cost: DishFoodCost | null | undefined }) {
  if (cost === undefined) return null;
  if (cost === null) return <span className="admin-badge studio-badge-todo">Belum ada resep</span>;
  const share = dish.kind === "item" && !dish.openPrice ? foodCostShare(cost.foodCost, dish.basePrice) : null;
  return (
    <span className="admin-badge studio-badge-cost">
      Food cost {share === null ? formatIdr(cost.foodCost) : formatShare(share)}
    </span>
  );
}

function DishRow({ slug, dish, costs }: { slug: string; dish: DishSummary; costs: Map<string, DishFoodCost> | null }) {
  return (
    <li>
      <Link
        href={`/admin/m/${slug}/menu/${dish.id}`}
        className="admin-row-link"
      >
        <span className="studio-dish-row-title">
          <strong>{dish.name}</strong>
          {!dish.isActive && <span className="admin-badge">Nonaktif</span>}
          {!dish.hasEnglish && (
            <span className="admin-badge studio-badge-todo">
              Belum ada nama English
            </span>
          )}
          <FoodCostBadge dish={dish} cost={costs ? (costs.get(dish.id) ?? null) : undefined} />
        </span>
        <span className="admin-muted">
          {[
            // A modifier's price lives on each option that offers it, so its own base price says nothing here.
            dish.kind !== "item"
              ? null
              : dish.openPrice
                ? `Harga terbuka ${formatIdr(dish.openPrice.min)}–${formatIdr(dish.openPrice.max)}, khusus kasir`
                : formatIdr(dish.basePrice),
            dish.groupCount > 0 ? `${dish.groupCount} grup kustomisasi` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </Link>
    </li>
  );
}

export default async function MenuPage({
  params,
}: {
  params: Promise<{ merchant: string }>;
}) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "menu.read")) {
    return (
      <p className="admin-error">
        Akun Anda tidak punya izin melihat menu {access.merchantName}.
      </p>
    );
  }
  const canWrite = hasPermission(access, "menu.write");
  const canPrice = hasPermission(access, "menu.price");
  const db = getDb();
  const canCost = hasPermission(access, "stock.manage") || hasPermission(access, "report.read");
  const [menu, foodCosts] = await Promise.all([
    getMenuOverview(db, access.merchantId),
    canCost ? costStore(db, access.merchantId, access.membershipId).then((storeId) => dishFoodCosts(db, access.merchantId, { storeId })) : null,
  ]);
  // Marks dishes without a recipe only once the merchant keeps recipes, so a menu that does not use
  // them is not covered in badges.
  const costs = foodCosts && foodCosts.size > 0 ? foodCosts : null;
  // A dish can sit in several categories; count it once.
  const menuDishes = [
    ...new Map(
      [...menu.categories.flatMap((c) => c.dishes), ...menu.uncategorized, ...menu.modifiers].map((d) => [d.id, d]),
    ).values(),
  ];
  const withoutEnglish = menuDishes.filter((d) => !d.hasEnglish).length;

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href="/admin">Beranda</Link> / <span>{access.merchantName}</span>
      </nav>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Menu</p>
        <h1>Menu {access.merchantName}</h1>
        <p>
          Menu ini berlaku untuk semua toko. Harga dan ketersediaan per toko
          diatur terpisah.
        </p>
        {withoutEnglish > 0 && (
          <p className="admin-muted">
            {withoutEnglish} dari {menuDishes.length} dish belum punya nama
            English. Tamu yang memilih EN melihat nama utamanya.
          </p>
        )}
      </header>

      <div className="studio-toolbar">
        <Link
          href={`/admin/m/${slug}/menu/highlights`}
          className="admin-button admin-button-quiet"
        >
          <CalendarClock size={16} aria-hidden="true" /> Unggulan &amp; jadwal
        </Link>
        <Link
          href={`/admin/m/${slug}/menu/tags`}
          className="admin-button admin-button-quiet"
        >
          <Tags size={16} aria-hidden="true" /> Label dish
        </Link>
        {canWrite && (
          <Link
            href={`/admin/m/${slug}/menu/import`}
            className="admin-button admin-button-quiet"
          >
            <ImageUp size={16} aria-hidden="true" /> Import dari foto menu
          </Link>
        )}
      </div>

      {canWrite && (
        // Collapsed by default so the dish list is the first thing staff see, even on a phone.
        <details className="studio-add-sheet">
          <summary className="admin-button">
            <Plus size={16} aria-hidden="true" /> Tambah dish
          </summary>
          <section aria-labelledby="new-dish-title" className="admin-panel">
            <h2 id="new-dish-title">Dish baru</h2>
            <ActionForm
              action={createDishAction.bind(null, slug)}
              className="admin-form admin-form-grid"
            >
              <label htmlFor="new-dish-name">Nama</label>
              <input
                id="new-dish-name"
                name="name"
                required
                maxLength={120}
                autoComplete="off"
              />
              <label htmlFor="new-dish-price">Harga dasar (Rp)</label>
              <input
                id="new-dish-price"
                name="basePrice"
                inputMode="numeric"
                defaultValue="0"
                readOnly={!canPrice}
                aria-describedby={canPrice ? undefined : "new-dish-price-note"}
              />
              {!canPrice && (
                <p id="new-dish-price-note" className="admin-muted admin-span">
                  Hanya akun dengan izin harga yang bisa mengisi harga.
                </p>
              )}
              {menu.categories.length > 0 && (
                <fieldset className="admin-span">
                  <legend>Kategori</legend>
                  {menu.categories.map((category) => (
                    <label key={category.id} className="admin-check">
                      <input
                        type="checkbox"
                        name="categoryIds"
                        value={category.id}
                      />{" "}
                      {category.name}
                    </label>
                  ))}
                </fieldset>
              )}
              <input type="hidden" name="kind" value="item" />
              <input type="hidden" name="isActive" value="on" />
              <div className="admin-span">
                <SubmitButton>Tambah dan atur detail</SubmitButton>
              </div>
            </ActionForm>
          </section>
        </details>
      )}

      <section aria-labelledby="categories-title">
        <h2 id="categories-title">Kategori</h2>
        {menu.categories.length === 0 && (
          <p className="admin-muted">Belum ada kategori.</p>
        )}
        {menu.categories.map((category, index) => (
          <article
            key={category.id}
            className="admin-panel"
            aria-labelledby={`category-${category.id}`}
          >
            <div className="admin-panel-head">
              <h3 id={`category-${category.id}`}>
                {category.name}
                {category.nameEn && (
                  <span className="admin-muted">
                    {" "}
                    · EN: <span lang="en">{category.nameEn}</span>
                  </span>
                )}
              </h3>
              {canWrite && (
                <div className="admin-actions">
                  <ActionForm
                    action={moveCategoryAction.bind(null, slug)}
                    announceSaved={false}
                    className="admin-inline"
                  >
                    <input
                      type="hidden"
                      name="categoryId"
                      value={category.id}
                    />
                    {index > 0 && (
                      <SubmitButton
                        variant="quiet"
                        name="direction"
                        value="up"
                        aria-label={`Naikkan ${category.name}`}
                      >
                        ↑
                      </SubmitButton>
                    )}
                    {index < menu.categories.length - 1 && (
                      <SubmitButton
                        variant="quiet"
                        name="direction"
                        value="down"
                        aria-label={`Turunkan ${category.name}`}
                      >
                        ↓
                      </SubmitButton>
                    )}
                  </ActionForm>
                </div>
              )}
            </div>
            {category.dishes.length === 0 ? (
              <p className="admin-muted">Belum ada dish di kategori ini.</p>
            ) : (
              <ul className="admin-list">
                {category.dishes.map((dish) => (
                  <DishRow key={dish.id} slug={slug} dish={dish} costs={costs} />
                ))}
              </ul>
            )}
            {canWrite && (
              <details className="admin-details">
                <summary>Ubah kategori</summary>
                <ActionForm
                  action={renameCategoryAction.bind(null, slug)}
                  className="admin-form admin-form-grid"
                >
                  <input type="hidden" name="categoryId" value={category.id} />
                  <label htmlFor={`rename-${category.id}`}>Nama kategori</label>
                  <input
                    id={`rename-${category.id}`}
                    name="name"
                    defaultValue={category.name}
                    required
                    maxLength={120}
                  />
                  <label htmlFor={`rename-en-${category.id}`}>
                    Nama kategori (English)
                  </label>
                  <input
                    type="hidden"
                    name="nameEnShown"
                    value={category.nameEn ?? ""}
                  />
                  <input
                    id={`rename-en-${category.id}`}
                    aria-describedby={`rename-en-hint-${category.id}`}
                    name="nameEn"
                    defaultValue={category.nameEn ?? ""}
                    maxLength={120}
                    autoComplete="off"
                    lang="en"
                    placeholder="Opsional"
                  />
                  <p
                    id={`rename-en-hint-${category.id}`}
                    className="admin-muted admin-span"
                  >
                    Untuk tamu yang memilih EN. Kosongkan untuk menghapus nama
                    English yang tersimpan.
                  </p>
                  <div className="admin-span">
                    <SubmitButton variant="quiet">Simpan nama</SubmitButton>
                  </div>
                </ActionForm>
                <ActionForm
                  action={deleteCategoryAction.bind(null, slug)}
                  confirm={`Hapus kategori ${category.name}? Dish di dalamnya tidak ikut terhapus.`}
                >
                  <input type="hidden" name="categoryId" value={category.id} />
                  <SubmitButton variant="danger">Hapus kategori</SubmitButton>
                </ActionForm>
              </details>
            )}
          </article>
        ))}
        {canWrite && (
          <ActionForm
            action={createCategoryAction.bind(null, slug)}
            resetOnSave
            className="admin-form admin-form-row"
          >
            <label htmlFor="new-category">Kategori baru</label>
            <input
              id="new-category"
              name="name"
              required
              maxLength={120}
              autoComplete="off"
            />
            <SubmitButton variant="quiet">Tambah kategori</SubmitButton>
          </ActionForm>
        )}
      </section>

      {menu.uncategorized.length > 0 && (
        <section aria-labelledby="uncategorized-title" className="admin-panel">
          <h2 id="uncategorized-title">Belum masuk kategori</h2>
          <p className="admin-muted">
            Tamu tidak bisa menemukan dish ini sampai dimasukkan ke kategori.
          </p>
          <ul className="admin-list">
            {menu.uncategorized.map((dish) => (
              <DishRow key={dish.id} slug={slug} dish={dish} costs={costs} />
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="modifiers-title" className="admin-panel">
        <h2 id="modifiers-title">Pilihan kustomisasi</h2>
        <p className="admin-muted">
          Dish yang hanya muncul sebagai pilihan, misalnya ukuran atau
          &ldquo;less ice&rdquo;. Tambahkan dari halaman dish induknya.
        </p>
        {menu.modifiers.length === 0 ? (
          <p className="admin-muted">Belum ada.</p>
        ) : (
          <ul className="admin-list">
            {menu.modifiers.map((dish) => (
              <DishRow key={dish.id} slug={slug} dish={dish} costs={costs} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
