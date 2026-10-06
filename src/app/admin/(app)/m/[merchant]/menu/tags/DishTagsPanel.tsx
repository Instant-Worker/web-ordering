import Link from "next/link";
import { DishTagPicker } from "@/components/admin/DishTagPicker";
import { getDb } from "@/server/db/client";
import { TAGS_PER_DISH_MAX, getDishTagIds, listTags } from "@/server/menu/tags";
import { saveDishTagsAction } from "./actions";

/** The "Label" section of the dish editor: which of the merchant's labels this dish carries. */
export async function DishTagsPanel({
  slug,
  merchantId,
  dishId,
  dishName,
  canWrite,
}: {
  slug: string;
  merchantId: string;
  dishId: string;
  dishName: string;
  canWrite: boolean;
}) {
  const db = getDb();
  const [tags, selected] = await Promise.all([listTags(db, merchantId), getDishTagIds(db, merchantId, dishId)]);
  const manage = `/admin/m/${slug}/menu/tags`;

  return (
    <section aria-labelledby="dish-tags-title" className="admin-panel">
      <h2 id="dish-tags-title">Label</h2>
      <p className="admin-muted">
        Tampil di kartu {dishName} di menu tamu, dan tamu bisa menyaring menu dengan label. Paling banyak{" "}
        {TAGS_PER_DISH_MAX}. Nama, warna dan urutan label diatur di <Link href={manage}>Label dish</Link>.
      </p>
      {tags.length === 0 ? (
        <p className="admin-muted">
          Belum ada label.{" "}
          {canWrite && (
            <Link href={manage} className="admin-link">
              Buat label pertama
            </Link>
          )}
        </p>
      ) : (
        <DishTagPicker
          action={saveDishTagsAction.bind(null, slug, dishId)}
          dishName={dishName}
          tags={tags.map(({ id, name, color }) => ({ id, name, color }))}
          initial={selected}
          max={TAGS_PER_DISH_MAX}
          disabled={!canWrite}
        />
      )}
    </section>
  );
}
