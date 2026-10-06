import Link from "next/link";
import { Plus, Tags } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { TagFields } from "@/components/admin/TagFields";
import { TagChip } from "@/components/menu/TagChip";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { TAGS_PER_DISH_MAX, TAGS_PER_MERCHANT_MAX, TAG_NAME_MAX, listTags } from "@/server/menu/tags";
import { createTagAction, deleteTagAction, moveTagAction, updateTagAction } from "./actions";

export const metadata = { title: "Label dish · Servana Studio" };

export default async function TagsPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "menu.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat menu {access.merchantName}.</p>;
  }
  const canWrite = hasPermission(access, "menu.write");
  const tags = await listTags(getDb(), access.merchantId);

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={`/admin/m/${slug}/menu`}>Menu</Link> / <span>Label dish</span>
      </nav>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Menu</p>
        <h1>Label dish</h1>
        <p>
          Label pendek seperti Pedas atau Best Seller tampil di kartu dish di Servana Order, dan tamu bisa menyaring
          menu dengan label. Pasang sampai {TAGS_PER_DISH_MAX} label di halaman tiap dish.
        </p>
      </header>

      <section className="studio-section" aria-labelledby="judul-label">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Tags size={20} />
          </span>
          <div>
            <h2 id="judul-label">Label {access.merchantName}</h2>
            <p>
              Urutan di sini adalah urutan label di kartu dish dan di baris saring menu tamu. Label yang belum dipasang
              di dish mana pun tidak tampil ke tamu.
            </p>
          </div>
        </header>
        {tags.length === 0 ? (
          <p className="studio-empty">Belum ada label.</p>
        ) : (
          <ul className="studio-tag-list">
            {tags.map((tag, index) => (
              <li key={tag.id}>
                <div className="studio-tag-row">
                  <span className="studio-tag-names">
                    <TagChip name={tag.name} color={tag.color} />
                    <span className="admin-muted">English: {tag.nameEn ?? `${tag.name} (sama)`}</span>
                  </span>
                  {canWrite && (
                    <ActionForm action={moveTagAction.bind(null, slug)} announceSaved={false} className="admin-inline studio-order-buttons">
                      <input type="hidden" name="tagId" value={tag.id} />
                      {index > 0 && (
                        <SubmitButton variant="quiet" name="direction" value="up" aria-label={`Naikkan label ${tag.name}`}>
                          ↑
                        </SubmitButton>
                      )}
                      {index < tags.length - 1 && (
                        <SubmitButton variant="quiet" name="direction" value="down" aria-label={`Turunkan label ${tag.name}`}>
                          ↓
                        </SubmitButton>
                      )}
                    </ActionForm>
                  )}
                </div>
                <p className="studio-tag-dishes">
                  {tag.dishes.length === 0 ? (
                    <span className="admin-muted">Belum dipasang di dish mana pun, jadi belum tampil ke tamu.</span>
                  ) : (
                    <>
                      <span className="admin-muted">Dipasang di {tag.dishes.length} dish: </span>
                      {tag.dishes.map((dish, i) => (
                        <span key={dish.id}>
                          {i > 0 && ", "}
                          <Link href={`/admin/m/${slug}/menu/${dish.id}`}>{dish.name}</Link>
                          {!dish.shown && <span className="admin-muted"> (tidak tampil di menu)</span>}
                        </span>
                      ))}
                    </>
                  )}
                </p>
                {canWrite && (
                  <details className="admin-details">
                    <summary>Ubah label {tag.name}</summary>
                    <ActionForm action={updateTagAction.bind(null, slug)} className="admin-form" aria-label={`Ubah label ${tag.name}`}>
                      <input type="hidden" name="tagId" value={tag.id} />
                      <TagFields initial={tag} maxLength={TAG_NAME_MAX} />
                      <div>
                        <SubmitButton variant="quiet">Simpan label</SubmitButton>
                      </div>
                    </ActionForm>
                    <ActionForm
                      action={deleteTagAction.bind(null, slug)}
                      confirm={
                        tag.dishes.length
                          ? `Hapus label ${tag.name}? Label ini dilepas dari ${tag.dishes.length} dish. Dish-nya tetap di menu.`
                          : `Hapus label ${tag.name}?`
                      }
                    >
                      <input type="hidden" name="tagId" value={tag.id} />
                      <SubmitButton variant="danger">Hapus label</SubmitButton>
                    </ActionForm>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canWrite &&
        (tags.length < TAGS_PER_MERCHANT_MAX ? (
          <section className="studio-section" aria-labelledby="judul-label-baru">
            <header>
              <span className="studio-icon-tile" aria-hidden="true">
                <Plus size={20} />
              </span>
              <div>
                <h2 id="judul-label-baru">Tambah label</h2>
                <p>Tulis apa adanya. Label tampil persis seperti yang Anda tulis, maksimal {TAG_NAME_MAX} karakter.</p>
              </div>
            </header>
            <ActionForm action={createTagAction.bind(null, slug)} resetOnSave className="admin-form" aria-label="Label baru">
              <TagFields maxLength={TAG_NAME_MAX} />
              <div>
                <SubmitButton>Tambah label</SubmitButton>
              </div>
            </ActionForm>
          </section>
        ) : (
          <p className="admin-muted">Sudah {TAGS_PER_MERCHANT_MAX} label, batas maksimal. Hapus satu untuk menambah yang baru.</p>
        ))}
    </>
  );
}
