import Link from "next/link";
import { CalendarClock, ImageUp, Plus, Tags } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { foodCostShare, formatShare } from "@/lib/costing/quantity";
import { formatIdr } from "@/lib/ordering/cart";
import { dishFoodCosts, dishStorePrices, type DishFoodCost } from "@/server/costing/report";
import { costStore } from "@/server/costing/ingredients";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getMenuOverview, type DishSummary } from "@/server/menu/service";
import {
  addDishesToCategoryAction,
  createCategoryAction,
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
function FoodCostBadge({
  dish,
  cost,
  storePrice,
}: {
  dish: DishSummary;
  cost: DishFoodCost | null | undefined;
  /** The dish's price at the same store the cost is priced at; null when the dish is not sold there. */
  storePrice: number | null | undefined;
}) {
  if (cost === undefined) return null;
  if (cost === null) return <span className="admin-badge studio-badge-todo">Belum ada resep</span>;
  // Both halves come from one store: the recipe is costed at `costStore`, so the price must be too.
  const share =
    dish.kind === "item" && !dish.openPrice && storePrice != null && storePrice > 0
      ? foodCostShare(cost.foodCost, storePrice)
      : null;
  return (
    <span className="admin-badge studio-badge-cost">
      Food cost {share === null ? formatIdr(cost.foodCost) : formatShare(share)}
    </span>
  );
}

function DishRow({
  slug,
  dish,
  costs,
  storePrices,
  uncategorized = false,
  remindEnglish,
}: {
  slug: string;
  dish: DishSummary;
  /** The merchant's food costs by dish; null when the viewer may not see them. */
  costs: Map<string, DishFoodCost> | null;
  /** Each dish's price at the store the costs are priced at; null when costs are hidden. */
  storePrices: Map<string, number> | null;
  uncategorized?: boolean;
  /** Only for a merchant that writes English names at all. */
  remindEnglish: boolean;
}) {
  return (
    <li>
      <Link
        href={`/admin/m/${slug}/menu/${dish.id}`}
        className="admin-row-link"
      >
        <span className="studio-dish-row-title">
          <strong>{dish.name}</strong>
          {!dish.isActive && <span className="admin-badge">Nonaktif</span>}
          {uncategorized && (
            <span className="admin-badge studio-badge-todo studio-badge-wrap">Belum tampil di menu tamu: pilih kategori</span>
          )}
          {remindEnglish && !dish.hasEnglish && (
            <span className="admin-badge studio-badge-todo">
              Belum ada nama English
            </span>
          )}
          <FoodCostBadge
            dish={dish}
            cost={costs ? (costs.get(dish.id) ?? null) : undefined}
            storePrice={storePrices ? (storePrices.get(dish.id) ?? null) : undefined}
          />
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
  const db = getDb();
  const canCost = hasPermission(access, "stock.manage") || hasPermission(access, "report.read");
  // One store for both halves of the badge: the recipe is costed at `costStore`, so the price the
  // share divides by must come from that same store (review of #186).
  const menu = await getMenuOverview(db, access.merchantId);
  const costStoreId = canCost ? await costStore(db, access.merchantId, access.membershipId) : null;
  const [foodCosts, storePrices] = canCost
    ? await Promise.all([
        dishFoodCosts(db, access.merchantId, { storeId: costStoreId }),
        dishStorePrices(db, access.merchantId, costStoreId, [...new Set([...menu.categories.flatMap((c) => c.dishes), ...menu.uncategorized].map((d) => d.id))]),
      ])
    : [null, null];
  // Marks dishes without a recipe only once the merchant keeps recipes, so a menu that does not use
  // them is not covered in badges.
  const costs = foodCosts && foodCosts.size > 0 ? foodCosts : null;
  // A dish can sit in several categories; count it once.
  const menuDishes = [
    ...new Map(
      // Customization choices are not items on the menu, so they are not counted here.
      [...menu.categories.flatMap((c) => c.dishes), ...menu.uncategorized].map((d) => [d.id, d]),
    ).values(),
  ];
  const remindEnglish = menuDishes.some((d) => d.hasEnglish);
  const withoutEnglish = remindEnglish ? menuDishes.filter((d) => !d.hasEnglish).length : 0;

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
            {withoutEnglish} dari {menuDishes.length} item menu belum punya nama
            English. Tamu yang memilih EN melihat nama utamanya.
          </p>
        )}
      </header>

      <div className="studio-toolbar">
        {canWrite && (
          <Link href={`/admin/m/${slug}/menu/new`} className="admin-button">
            <Plus size={16} aria-hidden="true" /> Tambah menu
          </Link>
        )}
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

      {menu.uncategorized.length > 0 && (
        <section aria-labelledby="uncategorized-title" className="admin-panel">
          <h2 id="uncategorized-title">Belum tampil di menu tamu</h2>
          <p className="admin-muted">
            Menu ini belum masuk kategori, jadi tamu belum bisa melihatnya. Pilih
            &ldquo;Masukkan menu yang belum berkategori&rdquo; di kartu kategori, atau buka menunya
            dan centang kategorinya.
          </p>
          <ul className="admin-list">
            {menu.uncategorized.map((dish) => (
              <DishRow key={dish.id} slug={slug} dish={dish} costs={costs} storePrices={storePrices} uncategorized remindEnglish={remindEnglish} />
            ))}
          </ul>
        </section>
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
                  <DishRow key={dish.id} slug={slug} dish={dish} costs={costs} storePrices={storePrices} remindEnglish={remindEnglish} />
                ))}
              </ul>
            )}
            {canWrite && (
              <div className="studio-category-add">
                <Link href={`/admin/m/${slug}/menu/new?category=${category.id}`} className="admin-button admin-button-quiet">
                  <Plus size={16} aria-hidden="true" /> Tambah menu di {category.name}
                </Link>
                {menu.uncategorized.length > 0 && (
                  <details className="admin-details">
                    <summary>Masukkan menu yang belum berkategori</summary>
                    <ActionForm action={addDishesToCategoryAction.bind(null, slug)} className="admin-form">
                      <input type="hidden" name="categoryId" value={category.id} />
                      <fieldset>
                        <legend>Pilih menu untuk {category.name}</legend>
                        {menu.uncategorized.map((dish) => (
                          <label key={dish.id} className="admin-check">
                            <input type="checkbox" name="dishIds" value={dish.id} /> {dish.name}
                          </label>
                        ))}
                      </fieldset>
                      <div>
                        <SubmitButton>Masukkan ke {category.name}</SubmitButton>
                      </div>
                    </ActionForm>
                  </details>
                )}
              </div>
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

      <section aria-labelledby="modifiers-title" className="admin-panel">
        <h2 id="modifiers-title">Isi pilihan tamu</h2>
        <p className="admin-muted">
          Jawaban di grup pilihan tamu, misalnya ukuran atau &ldquo;less
          ice&rdquo;. Ini bukan item menu dan tidak tampil sendiri di menu
          tamu. Tambahkan dari item menu yang memakainya.
        </p>
        {menu.modifiers.length === 0 ? (
          <p className="admin-muted">Belum ada.</p>
        ) : (
          <ul className="admin-list">
            {menu.modifiers.map((dish) => (
              <DishRow key={dish.id} slug={slug} dish={dish} costs={costs} storePrices={storePrices} remindEnglish={remindEnglish} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
