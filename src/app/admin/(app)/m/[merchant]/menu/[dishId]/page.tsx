import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import {
  AiDescribeButton,
  AiSuggestions,
} from "@/components/admin/AiDishHelpers";
import { getMenuAssistant } from "@/server/ai/anthropic";
import { formatIdr } from "@/lib/ordering/cart";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { aiAssistEnabled } from "@/server/telemetry/staff";
import { getDb } from "@/server/db/client";
import {
  getDishDetail,
  getMenuOverview,
  listOptionCandidates,
  type CustomizationGroup,
  type CustomizationOption,
} from "@/server/menu/service";
import {
  getDishStorePrices,
  type StoreDishPrice,
} from "@/server/menu/store-prices";
import { isUuid } from "@/server/menu/validation";
import { PHOTOS_PER_DISH } from "@/server/menu/photo";
import { listDishPhotos, type DishPhoto } from "@/server/menu/photos";
import { getObjectStorage } from "@/server/storage/object-storage";
import { HoursEditor } from "@/components/admin/HoursEditor";
import { getSchedule } from "@/server/menu/highlights";
import { accessibleStoreIds } from "@/server/stores/access";
import { saveScheduleAction } from "../highlights/actions";
import {
  addOptionAction,
  addSuggestedGroupAction,
  aiDescribeAction,
  aiSuggestAction,
  createGroupAction,
  deleteDishAction,
  deleteGroupAction,
  deletePhotoAction,
  moveGroupAction,
  moveOptionAction,
  removeOptionAction,
  saveStorePricesAction,
  setPrimaryPhotoAction,
  updateDishAction,
  updateGroupAction,
  updateOptionAction,
  uploadPhotoAction,
} from "../actions";

export const metadata = { title: "Dish · Servana Studio" };

interface Permissions {
  canWrite: boolean;
  canPrice: boolean;
}

/** Plain digits so the field round-trips through parseRupiah; the formatted amount is shown beside it. */
const priceValue = (rupiah: number) => String(rupiah);

function selectionRule(group: CustomizationGroup): string {
  if (group.minSelect === 0)
    return group.maxSelect === 1
      ? "Opsional, pilih 1"
      : `Opsional, sampai ${group.maxSelect}`;
  if (group.minSelect === group.maxSelect)
    return `Wajib pilih ${group.minSelect}`;
  return `Pilih ${group.minSelect} sampai ${group.maxSelect}`;
}

function OptionRow({
  slug,
  option,
  index,
  count,
  permissions,
}: {
  slug: string;
  option: CustomizationOption;
  index: number;
  count: number;
  permissions: Permissions;
}) {
  const label = option.childName;
  return (
    <li className="admin-option">
      <div className="admin-option-head">
        <span>
          <strong>{label}</strong>
          {!option.childIsActive && (
            <span className="admin-badge">Nonaktif</span>
          )}
          <span className="admin-muted">
            {" "}
            ·{" "}
            {option.priceDelta === 0
              ? "tanpa tambahan"
              : `${option.priceDelta > 0 ? "+" : "−"}${formatIdr(Math.abs(option.priceDelta))}`}
            {option.isDefault && " · bawaan"}
          </span>
        </span>
        <Link
          href={`/admin/m/${slug}/menu/${option.childDishId}`}
          className="admin-link"
        >
          {option.childGroupCount > 0
            ? `Atur ${option.childGroupCount} grup di dalam ${label}`
            : `Tambah tingkat di dalam ${label}`}
        </Link>
      </div>
      {permissions.canWrite && (
        <details className="admin-details">
          <summary>Ubah pilihan {label}</summary>
          <ActionForm
            action={updateOptionAction.bind(null, slug)}
            className="admin-form admin-form-grid"
          >
            <input type="hidden" name="optionId" value={option.id} />
            <label htmlFor={`delta-${option.id}`}>Tambahan harga (Rp)</label>
            <input
              id={`delta-${option.id}`}
              name="priceDelta"
              inputMode="numeric"
              defaultValue={priceValue(option.priceDelta)}
              readOnly={!permissions.canPrice}
            />
            <label htmlFor={`qty-${option.id}`}>Jumlah maksimal</label>
            <input
              id={`qty-${option.id}`}
              name="maxQty"
              inputMode="numeric"
              defaultValue={option.maxQty}
            />
            <label className="admin-check admin-span">
              <input
                type="checkbox"
                name="isDefault"
                defaultChecked={option.isDefault}
              />{" "}
              Terpilih otomatis
            </label>
            <div className="admin-span">
              <SubmitButton variant="quiet">Simpan pilihan</SubmitButton>
            </div>
          </ActionForm>
          <div className="admin-actions">
            <ActionForm
              action={moveOptionAction.bind(null, slug)}
              announceSaved={false}
              className="admin-inline"
            >
              <input type="hidden" name="optionId" value={option.id} />
              {index > 0 && (
                <SubmitButton
                  variant="quiet"
                  name="direction"
                  value="up"
                  aria-label={`Naikkan ${label}`}
                >
                  ↑
                </SubmitButton>
              )}
              {index < count - 1 && (
                <SubmitButton
                  variant="quiet"
                  name="direction"
                  value="down"
                  aria-label={`Turunkan ${label}`}
                >
                  ↓
                </SubmitButton>
              )}
            </ActionForm>
            <ActionForm
              action={removeOptionAction.bind(null, slug)}
              confirm={`Keluarkan ${label} dari grup ini? Dish ${label} sendiri tidak terhapus.`}
            >
              <input type="hidden" name="optionId" value={option.id} />
              <SubmitButton variant="danger">Keluarkan dari grup</SubmitButton>
            </ActionForm>
          </div>
        </details>
      )}
    </li>
  );
}

function GroupCard({
  slug,
  group,
  index,
  count,
  candidates,
  permissions,
}: {
  slug: string;
  group: CustomizationGroup;
  index: number;
  count: number;
  candidates: { id: string; name: string; kind: string }[];
  permissions: Permissions;
}) {
  const used = new Set(group.options.map((o) => o.childDishId));
  const available = candidates.filter((c) => !used.has(c.id));
  const tooFew = group.minSelect > group.options.length;
  return (
    <article className="admin-panel" aria-labelledby={`group-${group.id}`}>
      <div className="admin-panel-head">
        <h3 id={`group-${group.id}`}>
          {group.name}{" "}
          <span className="admin-muted">· {selectionRule(group)}</span>
        </h3>
        {permissions.canWrite && (
          <ActionForm
            action={moveGroupAction.bind(null, slug)}
            announceSaved={false}
            className="admin-inline"
          >
            <input type="hidden" name="groupId" value={group.id} />
            {index > 0 && (
              <SubmitButton
                variant="quiet"
                name="direction"
                value="up"
                aria-label={`Naikkan grup ${group.name}`}
              >
                ↑
              </SubmitButton>
            )}
            {index < count - 1 && (
              <SubmitButton
                variant="quiet"
                name="direction"
                value="down"
                aria-label={`Turunkan grup ${group.name}`}
              >
                ↓
              </SubmitButton>
            )}
          </ActionForm>
        )}
      </div>
      {tooFew && (
        <p className="admin-warning">
          Grup ini wajib dipilih {group.minSelect}, tapi baru punya{" "}
          {group.options.length} pilihan. Tamu tidak akan bisa memesan dish ini.
        </p>
      )}
      {group.options.length === 0 ? (
        <p className="admin-muted">Belum ada pilihan.</p>
      ) : (
        <ul className="admin-list admin-list-plain">
          {group.options.map((option, optionIndex) => (
            <OptionRow
              key={option.id}
              slug={slug}
              option={option}
              index={optionIndex}
              count={group.options.length}
              permissions={permissions}
            />
          ))}
        </ul>
      )}

      {permissions.canWrite && (
        <>
          <details className="admin-details">
            <summary>Tambah pilihan ke {group.name}</summary>
            <ActionForm
              action={addOptionAction.bind(null, slug)}
              resetOnSave
              className="admin-form admin-form-grid"
            >
              <input type="hidden" name="groupId" value={group.id} />
              <label htmlFor={`new-option-name-${group.id}`}>
                Pilihan baru
              </label>
              <input
                id={`new-option-name-${group.id}`}
                name="newName"
                maxLength={120}
                autoComplete="off"
                aria-describedby={`new-option-hint-${group.id}`}
              />
              <label htmlFor={`existing-${group.id}`}>
                atau dish yang sudah ada
              </label>
              <select
                id={`existing-${group.id}`}
                name="childDishId"
                defaultValue=""
              >
                <option value="">Tidak</option>
                {available.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.kind === "item" ? " (menu utama)" : ""}
                  </option>
                ))}
              </select>
              <p
                id={`new-option-hint-${group.id}`}
                className="admin-muted admin-span"
              >
                Pilih dish yang sudah ada untuk paket, misalnya minuman di dalam
                bundle. Pilihan baru cocok untuk ukuran atau level gula.
              </p>
              <label htmlFor={`new-option-delta-${group.id}`}>
                Tambahan harga (Rp)
              </label>
              <input
                id={`new-option-delta-${group.id}`}
                name="priceDelta"
                inputMode="numeric"
                defaultValue="0"
                readOnly={!permissions.canPrice}
              />
              <label htmlFor={`new-option-qty-${group.id}`}>
                Jumlah maksimal
              </label>
              <input
                id={`new-option-qty-${group.id}`}
                name="maxQty"
                inputMode="numeric"
                defaultValue="1"
              />
              <label className="admin-check admin-span">
                <input type="checkbox" name="isDefault" /> Terpilih otomatis
              </label>
              <div className="admin-span">
                <SubmitButton variant="quiet">Tambah pilihan</SubmitButton>
              </div>
            </ActionForm>
          </details>
          <details className="admin-details">
            <summary>Ubah grup {group.name}</summary>
            <ActionForm
              action={updateGroupAction.bind(null, slug)}
              className="admin-form admin-form-grid"
            >
              <input type="hidden" name="groupId" value={group.id} />
              <GroupFields idPrefix={group.id} group={group} />
              <div className="admin-span">
                <SubmitButton variant="quiet">Simpan grup</SubmitButton>
              </div>
            </ActionForm>
            <ActionForm
              action={deleteGroupAction.bind(null, slug)}
              confirm={`Hapus grup ${group.name} beserta ${group.options.length} pilihannya?`}
            >
              <input type="hidden" name="groupId" value={group.id} />
              <SubmitButton variant="danger">Hapus grup</SubmitButton>
            </ActionForm>
          </details>
        </>
      )}
    </article>
  );
}

function GroupFields({
  idPrefix,
  group,
}: {
  idPrefix: string;
  group?: CustomizationGroup;
}) {
  return (
    <>
      <label htmlFor={`${idPrefix}-name`}>Nama grup</label>
      <input
        id={`${idPrefix}-name`}
        name="name"
        defaultValue={group?.name}
        required
        maxLength={120}
        autoComplete="off"
        placeholder={group ? undefined : "Ukuran"}
      />
      <label htmlFor={`${idPrefix}-min`}>Minimal dipilih</label>
      <input
        id={`${idPrefix}-min`}
        name="minSelect"
        inputMode="numeric"
        defaultValue={group?.minSelect ?? 0}
      />
      <label htmlFor={`${idPrefix}-max`}>Maksimal dipilih</label>
      <input
        id={`${idPrefix}-max`}
        name="maxSelect"
        inputMode="numeric"
        defaultValue={group?.maxSelect ?? 1}
      />
    </>
  );
}

function Photos({
  slug,
  dishId,
  dishName,
  photos,
  canWrite,
  uploadEnabled,
}: {
  slug: string;
  dishId: string;
  dishName: string;
  photos: DishPhoto[];
  canWrite: boolean;
  uploadEnabled: boolean;
}) {
  return (
    <section aria-labelledby="photos-title" className="admin-panel">
      <h2 id="photos-title">Foto</h2>
      {photos.length === 0 ? (
        <p className="admin-muted">
          Belum ada foto. Tamu melihat nama dan harga saja.
        </p>
      ) : (
        <ul className="admin-photos">
          {photos.map((photo, index) => (
            <li key={photo.id} className="admin-photo">
              {/* Served straight from the merchant's bucket; the photo is already sized and compressed. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={photo.url}
                alt={`Foto ${index + 1} ${dishName}`}
                loading="lazy"
                width={160}
                height={160}
              />
              {photo.isPrimary && (
                <span className="admin-badge">Foto utama</span>
              )}
              {canWrite && (
                <div className="admin-photo-actions">
                  {!photo.isPrimary && (
                    <ActionForm
                      action={setPrimaryPhotoAction.bind(null, slug)}
                      announceSaved={false}
                    >
                      <input type="hidden" name="photoId" value={photo.id} />
                      <SubmitButton
                        variant="quiet"
                        aria-label={`Jadikan foto ${index + 1} utama`}
                      >
                        Jadikan utama
                      </SubmitButton>
                    </ActionForm>
                  )}
                  <ActionForm
                    action={deletePhotoAction.bind(null, slug)}
                    confirm={`Hapus foto ${index + 1} ${dishName}?`}
                    announceSaved={false}
                  >
                    <input type="hidden" name="photoId" value={photo.id} />
                    <SubmitButton
                      variant="danger"
                      aria-label={`Hapus foto ${index + 1}`}
                    >
                      Hapus
                    </SubmitButton>
                  </ActionForm>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && !uploadEnabled && (
        <p className="admin-muted">
          Upload foto belum diaktifkan di server ini. Hubungi admin Servana.
        </p>
      )}
      {canWrite && uploadEnabled && photos.length < PHOTOS_PER_DISH && (
        <ActionForm
          action={uploadPhotoAction.bind(null, slug, dishId)}
          resetOnSave
          className="admin-form admin-form-grid"
        >
          <label htmlFor="dish-photo">Tambah foto</label>
          <input
            id="dish-photo"
            name="photo"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
            required
          />
          <label className="admin-check admin-span">
            <input type="checkbox" name="tidy" defaultChecked /> Rapikan
            otomatis: luruskan, potong persegi, dan seimbangkan terang
          </label>
          <p className="admin-muted admin-span">
            Pakai foto asli dish Anda. JPG, PNG, WebP, atau GIF animasi (sampai
            10 detik), maksimal 10 MB. Foto utama tampil di menu tamu.
          </p>
          <div className="admin-span">
            <SubmitButton>Upload foto</SubmitButton>
          </div>
        </ActionForm>
      )}
    </section>
  );
}

const CHANNEL_LABELS: Record<string, string> = {
  dine_in: "Makan di tempat",
  takeaway: "Bawa pulang",
  delivery: "Antar",
  grabfood: "GrabFood",
  gofood: "GoFood",
  shopeefood: "ShopeeFood",
};

function StorePrices({
  slug,
  dishId,
  basePrice,
  showPrice,
  rows,
  canPrice,
  canAvailability,
}: {
  slug: string;
  dishId: string;
  basePrice: number;
  showPrice: boolean;
  rows: StoreDishPrice[];
  canPrice: boolean;
  canAvailability: boolean;
}) {
  const stores = new Map<string, { name: string; rows: StoreDishPrice[] }>();
  for (const row of rows) {
    const store = stores.get(row.storeId) ?? { name: row.storeName, rows: [] };
    store.rows.push(row);
    stores.set(row.storeId, store);
  }
  const canSave = canPrice || canAvailability;

  return (
    <section aria-labelledby="store-prices-title" className="admin-panel">
      <h2 id="store-prices-title">
        {showPrice
          ? "Harga dan ketersediaan per toko"
          : "Ketersediaan per toko"}
      </h2>
      {showPrice && (
        <p className="admin-muted">
          Kosongkan harga untuk memakai harga dasar {formatIdr(basePrice)}.
        </p>
      )}
      {stores.size === 0 ? (
        <p className="admin-muted">
          Belum ada toko aktif dengan channel yang menyala.
        </p>
      ) : (
        <ActionForm
          action={saveStorePricesAction.bind(null, slug, dishId)}
          className="admin-form"
        >
          {[...stores.entries()].map(([storeId, store]) => (
            <fieldset key={storeId} className="admin-store-prices">
              <legend>{store.name}</legend>
              {store.rows.map((row) => {
                const key = `${row.storeId}:${row.channel}`;
                const label = CHANNEL_LABELS[row.channel] ?? row.channel;
                return (
                  <div key={key} className="admin-store-price-row">
                    <input type="hidden" name="row" value={key} />
                    <span className="admin-store-channel">{label}</span>
                    {showPrice ? (
                      <input
                        name={`price:${key}`}
                        inputMode="numeric"
                        defaultValue={
                          row.price === null ? "" : String(row.price)
                        }
                        placeholder={String(basePrice)}
                        readOnly={!canPrice}
                        aria-label={`Harga ${label} di ${store.name}`}
                      />
                    ) : (
                      <input
                        type="hidden"
                        name={`price:${key}`}
                        value={row.price === null ? "" : String(row.price)}
                      />
                    )}
                    {canAvailability ? (
                      <label className="admin-check">
                        <input
                          type="checkbox"
                          name={`available:${key}`}
                          defaultChecked={row.isAvailable}
                        />{" "}
                        Tersedia
                      </label>
                    ) : (
                      <>
                        {row.isAvailable && (
                          <input
                            type="hidden"
                            name={`available:${key}`}
                            value="on"
                          />
                        )}
                        <span className="admin-muted">
                          {row.isAvailable ? "Tersedia" : "Habis"}
                        </span>
                      </>
                    )}
                  </div>
                );
              })}
            </fieldset>
          ))}
          {canSave && (
            <div>
              <SubmitButton>Simpan per toko</SubmitButton>
            </div>
          )}
        </ActionForm>
      )}
    </section>
  );
}

export default async function DishPage({
  params,
}: {
  params: Promise<{ merchant: string; dishId: string }>;
}) {
  const { merchant: slug, dishId } = await params;
  const context = await requireMerchant(slug);
  const { access } = context;
  if (!hasPermission(access, "menu.read")) {
    return (
      <p className="admin-error">
        Akun Anda tidak punya izin melihat menu {access.merchantName}.
      </p>
    );
  }
  if (!isUuid(dishId)) notFound();
  const db = getDb();
  const [dish, overview, candidates, storePrices, photos, restricted] =
    await Promise.all([
      getDishDetail(db, access.merchantId, dishId),
      getMenuOverview(db, access.merchantId),
      listOptionCandidates(db, access.merchantId, dishId),
      getDishStorePrices(db, access.merchantId, dishId, access.membershipId),
      listDishPhotos(db, access.merchantId, dishId),
      accessibleStoreIds(db, access.merchantId, access.membershipId),
    ]);
  if (!dish) notFound();
  const schedule =
    dish.kind === "item"
      ? await getSchedule(db, access.merchantId, { dishId: dish.id }, null)
      : null;
  const permissions = {
    canWrite: hasPermission(access, "menu.write"),
    canPrice: hasPermission(access, "menu.price"),
  };
  const disabled = !permissions.canWrite;
  const aiEnabled = getMenuAssistant() !== null && (await aiAssistEnabled(context));

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href="/admin">Beranda</Link> /{" "}
        <Link href={`/admin/m/${slug}/menu`}>Menu {access.merchantName}</Link> /{" "}
        <span>{dish.name}</span>
      </nav>
      <h1>{dish.name}</h1>
      {dish.usedIn.length > 0 && (
        <p className="admin-muted">
          Dipakai sebagai pilihan di:{" "}
          {dish.usedIn.map((use, i) => (
            <span key={`${use.dishId}-${use.groupName}`}>
              {i > 0 && ", "}
              <Link href={`/admin/m/${slug}/menu/${use.dishId}`}>
                {use.dishName}
              </Link>{" "}
              ({use.groupName})
            </span>
          ))}
        </p>
      )}

      <section aria-labelledby="details-title" className="admin-panel">
        <h2 id="details-title">Detail</h2>
        <ActionForm
          action={updateDishAction.bind(null, slug, dish.id)}
          className="admin-form admin-form-grid"
        >
          <fieldset disabled={disabled} className="admin-fieldset">
            <label htmlFor="dish-name">Nama</label>
            <input
              id="dish-name"
              name="name"
              defaultValue={dish.name}
              required
              maxLength={120}
            />
            <label htmlFor="dish-description">Deskripsi</label>
            <textarea
              id="dish-description"
              name="description"
              defaultValue={dish.description ?? ""}
              rows={3}
              maxLength={1000}
            />
            {aiEnabled && permissions.canWrite && (
              <AiDescribeButton
                action={aiDescribeAction.bind(null, slug, dish.id)}
                textareaId="dish-description"
              />
            )}
            <label htmlFor="dish-price">Harga dasar (Rp)</label>
            <input
              id="dish-price"
              name="basePrice"
              inputMode="numeric"
              defaultValue={priceValue(dish.basePrice)}
              readOnly={!permissions.canPrice}
            />
            <label htmlFor="dish-sku">SKU</label>
            <input
              id="dish-sku"
              name="sku"
              defaultValue={dish.sku ?? ""}
              maxLength={64}
            />
            <label htmlFor="dish-plu">PLU</label>
            <input
              id="dish-plu"
              name="plu"
              defaultValue={dish.plu ?? ""}
              maxLength={64}
            />
            <fieldset className="admin-span">
              <legend>Jenis</legend>
              <label className="admin-check">
                <input
                  type="radio"
                  name="kind"
                  value="item"
                  defaultChecked={dish.kind === "item"}
                />{" "}
                Menu utama, tampil di kategori
              </label>
              <label className="admin-check">
                <input
                  type="radio"
                  name="kind"
                  value="modifier"
                  defaultChecked={dish.kind === "modifier"}
                />{" "}
                Hanya pilihan kustomisasi
              </label>
            </fieldset>
            {overview.categories.length > 0 && (
              <fieldset className="admin-span">
                <legend>Kategori (untuk menu utama)</legend>
                {overview.categories.map((category) => (
                  <label key={category.id} className="admin-check">
                    <input
                      type="checkbox"
                      name="categoryIds"
                      value={category.id}
                      defaultChecked={dish.categoryIds.includes(category.id)}
                    />{" "}
                    {category.name}
                  </label>
                ))}
              </fieldset>
            )}
            <label className="admin-check admin-span">
              <input
                type="checkbox"
                name="isActive"
                defaultChecked={dish.isActive}
              />{" "}
              Aktif di semua toko
            </label>
            {permissions.canWrite && (
              <div className="admin-span">
                <SubmitButton>Simpan detail</SubmitButton>
              </div>
            )}
          </fieldset>
        </ActionForm>
      </section>

      <StorePrices
        slug={slug}
        dishId={dish.id}
        basePrice={dish.basePrice}
        showPrice={dish.kind === "item"}
        rows={storePrices}
        canPrice={permissions.canPrice}
        canAvailability={hasPermission(access, "menu.availability")}
      />

      <Photos
        slug={slug}
        dishId={dish.id}
        dishName={dish.name}
        photos={photos}
        canWrite={permissions.canWrite}
        uploadEnabled={getObjectStorage() !== null}
      />

      {schedule && (
        <section aria-labelledby="schedule-title" className="admin-panel">
          <h2 id="schedule-title">Jadwal tersedia</h2>
          <p className="admin-muted">
            Di luar jadwal, dish ini tampil tapi tidak bisa dipesan. Jadwal per
            toko dan jadwal kategori diatur di{" "}
            <Link href={`/admin/m/${slug}/menu/highlights`}>
              Unggulan &amp; jadwal
            </Link>
            .
          </p>
          <HoursEditor
            key={JSON.stringify(schedule.ranges)}
            action={saveScheduleAction.bind(null, slug)}
            fields={{ dishId: dish.id, storeId: "" }}
            initial={schedule.ranges}
            disabled={!permissions.canWrite || restricted !== null}
            label={`Jadwal ${dish.name}`}
            emptyText="Tanpa jadwal: dish ini selalu bisa dipesan selama toko buka."
            saveLabel="Simpan jadwal"
          />
        </section>
      )}

      <section aria-labelledby="groups-title">
        <h2 id="groups-title">Kustomisasi</h2>
        <p className="admin-muted">
          Setiap pilihan bisa punya grup kustomisasi sendiri. Buka pilihannya
          untuk menambah tingkat berikutnya.
        </p>
        {dish.groups.map((group, index) => (
          <GroupCard
            key={group.id}
            slug={slug}
            group={group}
            index={index}
            count={dish.groups.length}
            candidates={candidates}
            permissions={permissions}
          />
        ))}
        {aiEnabled && permissions.canWrite && (
          <AiSuggestions
            suggestAction={aiSuggestAction.bind(null, slug, dish.id)}
            addAction={addSuggestedGroupAction.bind(null, slug, dish.id)}
          />
        )}
        {permissions.canWrite && (
          <details className="admin-details" open={dish.groups.length === 0}>
            <summary>Tambah grup kustomisasi</summary>
            <ActionForm
              action={createGroupAction.bind(null, slug, dish.id)}
              resetOnSave
              className="admin-form admin-form-grid"
            >
              <GroupFields idPrefix="new-group" />
              <div className="admin-span">
                <SubmitButton variant="quiet">Tambah grup</SubmitButton>
              </div>
            </ActionForm>
          </details>
        )}
      </section>

      {permissions.canWrite && (
        <section aria-labelledby="danger-title" className="admin-panel">
          <h2 id="danger-title">Hapus dish</h2>
          <ActionForm
            action={deleteDishAction.bind(null, slug, dish.id)}
            confirm={`Hapus ${dish.name} dari menu?`}
          >
            <SubmitButton variant="danger">Hapus {dish.name}</SubmitButton>
          </ActionForm>
        </section>
      )}
    </>
  );
}
