import Link from "next/link";
import { CalendarClock, ImageUp, Plus, Table2, Tags } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { WITHOUT_RECIPE_FILTER, foodCostBadge, foodCostBasisNote, itemsWithoutRecipe, menuFilterHref, withoutRecipeLabel, withoutRecipeOnly, type SellingPrice } from "@/lib/costing/badge";
import { formatIdr } from "@/lib/ordering/cart";
import { dishFoodCosts, dishSellingPrices, type DishFoodCost } from "@/server/costing/report";
import { costStore } from "@/server/costing/ingredients";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { CategoryArtField } from "@/components/admin/CategoryArtField";
import { getMenuOverview, type DishSummary } from "@/server/menu/service";
import {
  addDishesToCategoryAction,
  createCategoryAction,
  deleteCategoryAction,
  moveCategoryAction,
  renameCategoryAction,
} from "./actions";

export const metadata = { title: "Menu · Servana Studio" };

/** Food cost per dish and what each dish sells for, both at the one branch the badges are priced at. */
interface MenuCosts {
  foodCosts: Map<string, DishFoodCost>;
  prices: Map<string, SellingPrice>;
  /** The branch both come from; null when the viewer may open no active branch (merchant prices). */
  branchName: string | null;
}

/**
 * The dish's food cost by its recipe (ADR-051): a share of the branch's price for a dish, rupiah for
 * a customization dish. Hidden without costs (no permission, or the merchant keeps no recipes yet)
 * and for a dish without a recipe, which the page counts in one line instead (#254). The badge's
 * accessible name and tooltip say which price and which branch the number is of.
 */
function FoodCostBadge({ dish, costs }: { dish: DishSummary; costs: MenuCosts | null }) {
  const cost = costs?.foodCosts.get(dish.id);
  if (!costs || !cost) return null;
  const badge = foodCostBadge(dish, cost.foodCost, costs.prices.get(dish.id), costs.branchName);
  return (
    <span className="admin-badge studio-badge-cost" title={badge.label}>
      <span aria-hidden="true">{badge.text}</span>
      <span className="admin-visually-hidden">{badge.label}</span>
    </span>
  );
}

function DishRow({
  slug,
  dish,
  costs,
  uncategorized = false,
  remindEnglish,
}: {
  slug: string;
  dish: DishSummary;
  /** Food costs and prices at the badge's branch; null when the viewer may not see them. */
  costs: MenuCosts | null;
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
          <FoodCostBadge dish={dish} costs={costs} />
        </span>
        <span className="admin-muted">
          {[
            // A modifier's price lives on each option that offers it, so its own base price says nothing here.
            dish.kind !== "item"
              ? null
              : dish.openPrice
                ? `Harga terbuka ${formatIdr(dish.openPrice.min)}–${formatIdr(dish.openPrice.max)}, khusus kasir`
                : formatIdr(dish.basePrice),
            dish.groupCount > 0 ? `${dish.groupCount} grup pilihan` : null,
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
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ resep?: string }>;
}) {
  const [{ merchant: slug }, { resep }] = await Promise.all([params, searchParams]);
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
  const [menu, menuCosts] = await Promise.all([
    getMenuOverview(db, access.merchantId),
    canCost
      ? costStore(db, access.merchantId, access.membershipId).then(async (store) => {
          // The cost and the price it is a share of come from the same branch.
          const [foodCosts, prices] = await Promise.all([
            dishFoodCosts(db, access.merchantId, { storeId: store?.id ?? null }),
            dishSellingPrices(db, access.merchantId, store?.id ?? null),
          ]);
          return { foodCosts, prices, branchName: store?.name ?? null };
        })
      : null,
  ]);
  // Marks dishes without a recipe only once the merchant keeps recipes, so a menu that does not use
  // them is not covered in badges.
  const costs = menuCosts && menuCosts.foodCosts.size > 0 ? menuCosts : null;
  // A dish can sit in several categories; count it once.
  const menuDishes = [
    ...new Map(
      // Customization choices are not items on the menu, so they are not counted here.
      [...menu.categories.flatMap((c) => c.dishes), ...menu.uncategorized].map((d) => [d.id, d]),
    ).values(),
  ];
  const remindEnglish = menuDishes.some((d) => d.hasEnglish);
  // Items on the menu without a recipe, counted once instead of a badge on every row (#254).
  const withoutRecipe = costs ? itemsWithoutRecipe(menuDishes, costs.foodCosts) : 0;
  const withoutEnglish = remindEnglish ? menuDishes.filter((d) => !d.hasEnglish).length : 0;
  // "12 item belum ada resep" filters the list to those items (#455): one count, no tag on every row.
  const onlyWithoutRecipe = Boolean(costs) && resep === WITHOUT_RECIPE_FILTER;
  const shown = <T extends { id: string; kind: string }>(dishes: readonly T[]): readonly T[] =>
    onlyWithoutRecipe && costs ? withoutRecipeOnly(dishes, costs.foodCosts) : dishes;
  const uncategorized = shown(menu.uncategorized);
  const categories = onlyWithoutRecipe
    ? menu.categories.map((c) => ({ ...c, dishes: shown(c.dishes) })).filter((c) => c.dishes.length > 0)
    : menu.categories;

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href="/admin">Beranda</Link> / <span>{access.merchantName}</span>
      </nav>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Menu</p>
        <h1>Menu {access.merchantName}</h1>
        <p>
          Menu ini berlaku untuk semua cabang. Harga dan ketersediaan per cabang
          diatur terpisah.
        </p>
        {costs && (
          <p className="admin-muted" data-testid="food-cost-basis">
            {foodCostBasisNote(costs.branchName, 0)}
            {withoutRecipe > 0 && !onlyWithoutRecipe && (
              <>
                {" "}
                <Link href={menuFilterHref(slug, true)} className="studio-recipe-filter">
                  {withoutRecipeLabel(withoutRecipe)}
                </Link>
              </>
            )}
          </p>
        )}
        {onlyWithoutRecipe && (
          <p className="studio-store-notice" role="status">
            Menampilkan {withoutRecipeLabel(withoutRecipe)}. Isi resepnya di halaman tiap item.{" "}
            <Link href={menuFilterHref(slug, false)} className="studio-recipe-filter">
              Tampilkan semua menu
            </Link>
          </p>
        )}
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
          <Tags size={16} aria-hidden="true" /> Label item
        </Link>
        <Link href={`/admin/m/${slug}/menu/table`} className="admin-button admin-button-quiet">
          <Table2 size={16} aria-hidden="true" /> Edit massal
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

      {uncategorized.length > 0 && (
        <section aria-labelledby="uncategorized-title" className="admin-panel">
          <h2 id="uncategorized-title">Belum tampil di menu tamu</h2>
          <p className="admin-muted">
            Menu ini belum masuk kategori, jadi tamu belum bisa melihatnya. Pilih
            &ldquo;Masukkan menu yang belum berkategori&rdquo; di kartu kategori, atau buka menunya
            dan centang kategorinya.
          </p>
          <ul className="admin-list">
            {uncategorized.map((dish) => (
              <DishRow key={dish.id} slug={slug} dish={dish} costs={costs} uncategorized remindEnglish={remindEnglish} />
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="categories-title">
        <h2 id="categories-title">Kategori</h2>
        {categories.length === 0 && (
          <p className="admin-muted">{onlyWithoutRecipe ? "Tidak ada item tanpa resep di kategori." : "Belum ada kategori."}</p>
        )}
        {categories.map((category, index) => (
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
              {/* Reordering needs the whole list in view, so not while it is filtered. */}
              {canWrite && !onlyWithoutRecipe && (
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
                    {index < categories.length - 1 && (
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
              <p className="admin-muted">Belum ada item di kategori ini.</p>
            ) : (
              <ul className="admin-list">
                {category.dishes.map((dish) => (
                  <DishRow key={dish.id} slug={slug} dish={dish} costs={costs} remindEnglish={remindEnglish} />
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
                  <CategoryArtField categoryId={category.id} value={category.artKind} />
                  <div className="admin-span">
                    <SubmitButton variant="quiet">Simpan kategori</SubmitButton>
                  </div>
                </ActionForm>
                <ActionForm
                  action={deleteCategoryAction.bind(null, slug)}
                  confirm={`Hapus kategori ${category.name}? Item di dalamnya tidak ikut terhapus.`}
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

      {!onlyWithoutRecipe && (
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
              <DishRow key={dish.id} slug={slug} dish={dish} costs={costs} remindEnglish={remindEnglish} />
            ))}
          </ul>
        )}
      </section>
      )}
    </>
  );
}
