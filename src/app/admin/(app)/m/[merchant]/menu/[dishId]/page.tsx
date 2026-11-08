import { takeUpToLabel } from "@/lib/menu/selection-rule";
import Link from "next/link";
import { notFound } from "next/navigation";
import { choicesShortAt } from "@/server/menu/choice-availability";
import { StorePriceFields } from "@/components/admin/StorePriceFields";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { AutoSaveForm, AutoSaveProvider } from "@/components/admin/AutoSave";
import { FreePriceConfirmFor } from "@/components/admin/FreePriceConfirm";
import {
  AiDescribeButton,
  AiSuggestions,
} from "@/components/admin/AiDishHelpers";
import { getMenuAssistant } from "@/server/ai/anthropic";
import { formatIdr } from "@/lib/ordering/cart";
import { GUEST_OPTION_QTY_MAX } from "@/lib/ordering/guest-order";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { aiAssistEnabled } from "@/server/telemetry/staff";
import { getDb } from "@/server/db/client";
import { buildModifierTree } from "@/server/order/menu-tree";
import { loadModifierRows, type ModifierRows } from "@/server/order/modifier-rows";
import {
  getDishDetail,
  getMenuOverview,
  listOptionCandidates,
  type CustomizationGroup,
  type CustomizationOption,
  type DishDetail,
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
import { ReusableGroupPicker } from "@/components/admin/ReusableGroupPicker";
import { listReusableGroups } from "@/server/menu/quick-add";
import { DefaultArt } from "@/components/ordering/DefaultArt";
import { artKindOfCategories, type ArtKind } from "@/lib/menu/art-kind";
import { DishPreviewLayout } from "@/components/admin/DishPreview";
import { getGuestLook } from "@/server/brand/guest-look";
import type { DishDraft } from "@/lib/menu/dish-preview";
import { DishCounterFields } from "@/components/admin/DishCounterFields";
import { OptionRowsField } from "@/components/admin/OptionRowsField";
import { SelectionRuleFields } from "@/components/admin/SelectionRuleFields";
import { describeRange, priceRange } from "@/lib/menu/selection-rule";
import { dishStockByStore } from "@/server/menu/stock";
import { setTrackStockAction } from "../../stock/actions";
import { getSchedule } from "@/server/menu/highlights";
import { accessibleStoreIds } from "@/server/stores/access";
import { SELL_AT_STORE_PERMISSION, dishNotSoldStores } from "@/server/menu/not-sold";
import { NOT_SOLD_HERE, STORE_PRICES_HEADING, stockLine } from "@/lib/menu/not-sold";
import { saveScheduleAction } from "../highlights/actions";
import { DishTagsPanel } from "../tags/DishTagsPanel";
import { RecipeSection } from "./RecipeSection";
import {
  addOptionAction,
  addSuggestedGroupAction,
  copyGroupsAction,
  aiDescribeAction,
  aiSuggestAction,
  createGroupAction,
  deleteDishAction,
  deleteGroupAction,
  leaveSharedGroupAction,
  deletePhotoAction,
  moveGroupAction,
  moveOptionAction,
  removeOptionAction,
  saveDishCounterSettingsAction,
  saveStorePricesAction,
  sellAtStoreAction,
  setPrimaryPhotoAction,
  updateDishAction,
  saveDishSynonymsAction,
  updateGroupAction,
  undoDishChangeAction,
  updateOptionAction,
  uploadPhotoAction,
} from "../actions";
import { MAX_SYNONYMS, listDishSynonyms } from "@/server/menu/synonyms";
import { dishHistory, undoableDishChange } from "@/server/menu/history";
import { PermissionNotice } from "@/components/admin/PermissionNotice";

export const metadata = { title: "Item menu · Servana Studio" };

const historyTime = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });

/** The saved dish as the guest preview starts from it. */
function dishDraft(merchantId: string, dish: DishDetail, photoUrl: string | null, rows: ModifierRows, dishArt: (dishId: string) => ArtKind, optionArt: (dishId: string) => ArtKind): DishDraft {
  return {
    id: dish.id,
    merchantId,
    name: dish.name,
    nameEn: dish.nameEn,
    description: dish.description,
    descriptionEn: dish.descriptionEn,
    price: dish.basePrice,
    isActive: dish.isActive,
    photoUrl,
    artKind: dishArt(dish.id),
    groups: dish.groups.map((group) => ({
      id: group.id,
      name: group.name,
      nameEn: group.nameEn,
      minSelect: group.minSelect,
      maxSelect: group.maxSelect,
      options: group.options.map((option) => ({
        id: option.id,
        name: option.childName,
        nameEn: option.childNameEn,
        priceDelta: option.priceDelta,
        isDefault: option.isDefault,
        maxQty: option.maxQty,
        isActive: option.childIsActive,
        artKind: optionArt(option.childDishId),
        // The option's own groups, from level 2, as guests would get them (#364).
        below: belowOption(option.childDishId, rows),
      })),
    })),
  };
}

function belowOption(childDishId: string, rows: ModifierRows): DishDraft["groups"][number]["options"][number]["below"] {
  if (!rows.groupsByDish.has(childDishId)) return undefined;
  return buildModifierTree(childDishId, rows, rows.maxDepth, 2);
}

interface Permissions {
  canWrite: boolean;
  canPrice: boolean;
}

/** Plain digits so the field round-trips through parseRupiah; the formatted amount is shown beside it. */
const priceValue = (rupiah: number) => String(rupiah);

const selectionRule = (group: CustomizationGroup) => describeRange(group.minSelect, group.maxSelect);

const extraPrice = (delta: number) =>
  delta === 0 ? "gratis" : `${delta > 0 ? "+" : "−"}${formatIdr(Math.abs(delta))}`;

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
            {option.childNameEn && (
              <>
                · EN: <span lang="en">{option.childNameEn}</span>{" "}
              </>
            )}
            · {extraPrice(option.priceDelta)}
            {option.isDefault && " · langsung terpilih"}
            {takeUpToLabel(option.maxQty) && ` · ${takeUpToLabel(option.maxQty)}`}
          </span>
        </span>
        {option.childGroupCount > 0 && (
          <Link
            href={`/admin/m/${slug}/menu/${option.childDishId}`}
            className="admin-link"
          >
            Atur {option.childGroupCount} grup di dalam {label}
          </Link>
        )}
      </div>
      {permissions.canWrite && (
        <details className="admin-details">
          <summary>Ubah pilihan {label}</summary>
          <AutoSaveForm
            action={updateOptionAction.bind(null, slug)}
            className="admin-form admin-form-grid"
            aria-label={`Pilihan ${label}`}
          >
            <input type="hidden" name="optionId" value={option.id} />
            <input type="hidden" name="childNameEnShown" value={option.childNameEn ?? ""} />
            <label htmlFor={`name-en-${option.id}`}>Nama (English)</label>
            <input
              id={`name-en-${option.id}`}
              name="childNameEn"
              defaultValue={option.childNameEn ?? ""}
              maxLength={120}
              autoComplete="off"
              lang="en"
              aria-describedby={`name-en-hint-${option.id}`}
            />
            <p id={`name-en-hint-${option.id}`} className="admin-muted admin-span">
              Untuk tamu yang memilih EN. Ini nama English item {label} sendiri,
              jadi berlaku di semua tempat {label} tampil. Kosongkan untuk
              menghapusnya; kalau tidak diubah, nama yang tersimpan tetap.
            </p>
            <label htmlFor={`delta-${option.id}`}>Tambahan harga (Rp)</label>
            <input
              id={`delta-${option.id}`}
              name="priceDelta"
              inputMode="numeric"
              defaultValue={priceValue(option.priceDelta)}
              readOnly={!permissions.canPrice}
              required
            />
            <label htmlFor={`qty-${option.id}`}>
              Boleh diambil berapa kali
            </label>
            <input
              id={`qty-${option.id}`}
              name="maxQty"
              inputMode="numeric"
              defaultValue={option.maxQty}
              aria-describedby={`qty-hint-${option.id}`}
            />
            <p id={`qty-hint-${option.id}`} className="admin-muted admin-span">
              Biarkan 1. Isi lebih dari 1 untuk pilihan seperti extra shot yang
              bisa diambil dobel, paling banyak {GUEST_OPTION_QTY_MAX}.
              {option.maxQty > GUEST_OPTION_QTY_MAX && (
                <strong>
                  {" "}Sekarang {option.maxQty}, tamu hanya bisa mengambil {GUEST_OPTION_QTY_MAX}.
                  Turunkan dulu.
                </strong>
              )}
            </p>
            <label className="admin-check admin-span">
              <input
                type="checkbox"
                name="isDefault"
                defaultChecked={option.isDefault}
              />{" "}
              Langsung terpilih saat tamu membuka menu ini
            </label>
          </AutoSaveForm>
          {option.childGroupCount === 0 && (
            <p className="admin-muted">
              Pilihan ini butuh pilihan lagi, misalnya ukuran di dalam minuman
              paket?{" "}
              <Link href={`/admin/m/${slug}/menu/${option.childDishId}`}>
                Atur pilihan di dalam {label}
              </Link>
              .
            </p>
          )}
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
              confirm={`Keluarkan ${label} dari grup ini? Item menu ${label} sendiri tidak terhapus.`}
            >
              <input type="hidden" name="optionId" value={option.id} />
              <SubmitButton variant="danger" aria-label={`Keluarkan ${label} dari grup`}>
                Keluarkan dari grup
              </SubmitButton>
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
          <span className="admin-muted">
            {group.nameEn && (
              <>
                · EN: <span lang="en">{group.nameEn}</span>{" "}
              </>
            )}
            · {selectionRule(group)}
          </span>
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
      {group.sharedWith.length > 0 && (
        <div className="studio-shared-group">
          <p>
            Grup ini juga dipakai di{" "}
            {group.sharedWith.map((d, i) => (
              <span key={d.dishId}>
                {i > 0 && (i === group.sharedWith.length - 1 ? " dan " : ", ")}
                <Link href={`/admin/m/${slug}/menu/${d.dishId}`}>{d.dishName}</Link>
              </span>
            ))}
            . Nama, aturan, dan pilihan yang ditambah, diubah, atau diurutkan ikut ke semua. Mengeluarkan pilihan dan harga pilihan per cabang hanya berlaku di item ini.
          </p>
          {permissions.canWrite && (
            <ActionForm
              action={leaveSharedGroupAction.bind(null, slug)}
              confirm={`Lepas ${group.name} dari grup bersama? Setelah itu, mengubah grup ini hanya mengubah item ini.`}
              className="admin-inline"
            >
              <input type="hidden" name="groupId" value={group.id} />
              <SubmitButton variant="quiet">Lepas dari grup bersama</SubmitButton>
            </ActionForm>
          )}
        </div>
      )}
      {tooFew && (
        <p className="admin-warning">
          Grup ini wajib dipilih {group.minSelect}, tapi baru punya{" "}
          {group.options.length} pilihan. Tamu tidak akan bisa memesan item ini.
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
                Nama pilihan
              </label>
              <input
                id={`new-option-name-${group.id}`}
                name="newName"
                maxLength={120}
                autoComplete="off"
                placeholder="Contoh: Extra shot"
              />
              <label htmlFor={`new-option-name-en-${group.id}`}>
                Nama pilihan (English)
              </label>
              <input
                id={`new-option-name-en-${group.id}`}
                name="newNameEn"
                maxLength={120}
                autoComplete="off"
                lang="en"
                placeholder="Opsional"
              />
              <label htmlFor={`new-option-delta-${group.id}`}>
                Tambahan harga (Rp)
              </label>
              <input
                id={`new-option-delta-${group.id}`}
                name="priceDelta"
                inputMode="numeric"
                placeholder="0 = gratis"
                readOnly={!permissions.canPrice}
              />
              <input type="hidden" name="maxQty" value="1" />
              <label className="admin-check admin-span">
                <input type="checkbox" name="isDefault" /> Langsung terpilih
                saat tamu membuka menu ini
              </label>
              {available.length > 0 && (
                <details className="admin-details admin-span">
                  <summary>Pakai menu yang sudah ada (untuk paket)</summary>
                  <label htmlFor={`existing-${group.id}`}>
                    Menu yang sudah ada
                  </label>
                  <select
                    id={`existing-${group.id}`}
                    name="childDishId"
                    defaultValue=""
                    aria-describedby={`new-option-hint-${group.id}`}
                  >
                    <option value="">Tidak</option>
                    {available.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.kind === "item" ? " (menu utama)" : ""}
                      </option>
                    ))}
                  </select>
                  <p id={`new-option-hint-${group.id}`} className="admin-muted">
                    Untuk paket, misalnya memilih minuman di dalam bundle. Stok
                    dan kode POS ikut menu itu. Kosongkan nama pilihan di atas.
                  </p>
                </details>
              )}
              <div className="admin-span">
                <SubmitButton variant="quiet">Tambah pilihan</SubmitButton>
              </div>
            </ActionForm>
          </details>
          <details className="admin-details">
            <summary>Ubah grup {group.name}</summary>
            <AutoSaveForm
              action={updateGroupAction.bind(null, slug)}
              className="admin-form admin-form-grid"
              aria-label={`Grup ${group.name}`}
            >
              <input type="hidden" name="groupId" value={group.id} />
              {/* What this page loaded, so a save from another tab meanwhile is not overwritten (#449). */}
              <input
                type="hidden"
                name="seen"
                value={JSON.stringify({ name: group.name, nameEn: group.nameEn, minSelect: group.minSelect, maxSelect: group.maxSelect })}
              />
              <GroupFields idPrefix={group.id} group={group} />
            </AutoSaveForm>
            <ActionForm
              action={deleteGroupAction.bind(null, slug)}
              confirm={
                group.sharedWith.length > 0
                  ? `Hapus ${group.name} dari item ini? Item lain yang memakainya tidak berubah.`
                  : `Hapus grup ${group.name} beserta ${group.options.length} pilihannya?`
              }
            >
              <input type="hidden" name="groupId" value={group.id} />
              <SubmitButton variant="danger">{group.sharedWith.length > 0 ? "Hapus dari item ini" : "Hapus grup"}</SubmitButton>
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
        placeholder={group ? undefined : "Contoh: Level gula"}
      />
      <label htmlFor={`${idPrefix}-name-en`}>Nama grup (English)</label>
      <input type="hidden" name="nameEnShown" value={group?.nameEn ?? ""} />
      <input
        id={`${idPrefix}-name-en`}
        name="nameEn"
        defaultValue={group?.nameEn ?? ""}
        maxLength={120}
        autoComplete="off"
        lang="en"
        placeholder="Opsional"
      />
      {group?.nameEn && (
        <p className="admin-muted admin-span">
          Kosongkan untuk menghapus nama English yang tersimpan.
        </p>
      )}
      <SelectionRuleFields
        min={group?.minSelect ?? 1}
        max={group?.maxSelect ?? 1}
      />
    </>
  );
}

function Photos({
  slug,
  dishId,
  dishName,
  photos,
  artKind,
  canWrite,
  uploadEnabled,
}: {
  slug: string;
  dishId: string;
  dishName: string;
  photos: DishPhoto[];
  /** The sample picture guests see while the dish has no photo: the kind of its category (ORD2-15b). */
  artKind: ArtKind;
  canWrite: boolean;
  uploadEnabled: boolean;
}) {
  return (
    <section aria-labelledby="photos-title" className="admin-panel">
      <h2 id="photos-title">Foto</h2>
      {photos.length === 0 ? (
        <div className="studio-art-kind">
          <span className="studio-art-kind__sample">
            <DefaultArt kind="dish" art={artKind} label="Gambar contoh" />
          </span>
          <div>
            <p className="admin-muted">
              Belum ada foto. Tamu melihat gambar sementara ini.
            </p>
            {canWrite && uploadEnabled && (
              <a className="admin-button admin-button-quiet" href="#menu-photo">
                Unggah foto
              </a>
            )}
          </div>
        </div>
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
          <label htmlFor="menu-photo">Tambah foto</label>
          <input
            id="menu-photo"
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
            Pakai foto asli item Anda. JPG, PNG, WebP, atau GIF animasi (maksimal
            48 frame, sekitar 4 detik), maksimal 10 MB. Foto utama tampil di menu tamu.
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
  notSold,
  canPrice,
  canAvailability,
  canChangeWhereSold,
}: {
  slug: string;
  dishId: string;
  basePrice: number;
  showPrice: boolean;
  rows: StoreDishPrice[];
  /** Branches that do not sell the item at all (#421): listed apart, with "Jual di cabang ini". */
  notSold: { id: string; name: string }[];
  canPrice: boolean;
  canAvailability: boolean;
  /** menu.write (PM, #421): only a menu editor changes which branches sell the item. */
  canChangeWhereSold: boolean;
}) {
  const stores = new Map<string, { name: string; rows: StoreDishPrice[] }>();
  const notSoldIds = new Set(notSold.map((store) => store.id));
  for (const row of rows) {
    if (notSoldIds.has(row.storeId)) continue;
    const store = stores.get(row.storeId) ?? { name: row.storeName, rows: [] };
    store.rows.push(row);
    stores.set(row.storeId, store);
  }
  const canSave = canPrice || canAvailability;

  return (
    <section aria-labelledby="store-prices-title" className="admin-panel">
      <h2 id="store-prices-title">
        {showPrice ? STORE_PRICES_HEADING.item : STORE_PRICES_HEADING.modifier}
      </h2>
      {showPrice && canPrice && (
        <p className="admin-muted">
          Kosongkan harga untuk memakai harga dasar {formatIdr(basePrice)}.
        </p>
      )}
      {showPrice && !canPrice && (
        <p className="admin-muted">
          Harga di sini hanya bisa dilihat. Perlu izin “Ubah harga dasar dan
          harga per toko” untuk mengubahnya.
        </p>
      )}
      {notSold.length > 0 && (
        <ul className="studio-not-sold" aria-label="Cabang yang tidak menjual item ini">
          {notSold.map((store) => (
            <li key={store.id}>
              <div>
                <strong>{store.name}</strong>
                <span className="admin-muted">
                  {NOT_SOLD_HERE}. Tamu dan kasir di cabang ini tidak melihatnya.
                </span>
              </div>
              {canChangeWhereSold && (
                <ActionForm action={sellAtStoreAction.bind(null, slug, dishId, store.id)}>
                  <SubmitButton variant="quiet" aria-label={`Jual di ${store.name}`}>Jual di cabang ini</SubmitButton>
                </ActionForm>
              )}
            </li>
          ))}
        </ul>
      )}
      {stores.size === 0 ? (
        notSold.length === 0 && (
          <p className="admin-muted">
            Belum ada cabang aktif dengan cara pesan yang menyala.
          </p>
        )
      ) : (
        <ActionForm
          action={saveStorePricesAction.bind(null, slug, dishId)}
          className="admin-form"
        >
          {[...stores.entries()].map(([storeId, store]) => (
            <StorePriceFields
              key={storeId}
              storeId={storeId}
              storeName={store.name}
              basePrice={basePrice}
              showPrice={showPrice}
              rows={store.rows.map((row) => ({ channel: row.channel, label: CHANNEL_LABELS[row.channel] ?? row.channel, price: row.price, isAvailable: row.isAvailable }))}
              canPrice={canPrice}
              canAvailability={canAvailability}
            />
          ))}
          {canSave && (
            <div>
              <SubmitButton>Simpan harga per cabang</SubmitButton>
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
  const [dish, overview, candidates, reusable, storePrices, photos, restricted, notSold] =
    await Promise.all([
      getDishDetail(db, access.merchantId, dishId),
      getMenuOverview(db, access.merchantId),
      listOptionCandidates(db, access.merchantId, dishId),
      listReusableGroups(db, access.merchantId),
      getDishStorePrices(db, access.merchantId, dishId, access.membershipId),
      listDishPhotos(db, access.merchantId, dishId),
      accessibleStoreIds(db, access.merchantId, access.membershipId),
      dishNotSoldStores(db, access.merchantId, dishId, access.membershipId),
    ]);
  if (!dish) notFound();
  const actor = { merchantId: access.merchantId, membershipId: access.membershipId };
  const canStock = hasPermission(access, "stock.manage");
  const [schedule, stock] = await Promise.all([
    dish.kind === "item"
      ? getSchedule(db, access.merchantId, { dishId: dish.id }, null)
      : null,
    dish.kind === "item" && dish.trackStock
      ? dishStockByStore(db, actor, dish.id)
      : [],
  ]);
  const permissions = {
    canWrite: hasPermission(access, "menu.write"),
    canPrice: hasPermission(access, "menu.price"),
  };
  const disabled = !permissions.canWrite;
  const canRequestAccess = (hasPermission(access, "menu.read") || hasPermission(access, "menu.availability")) && !permissions.canWrite;
  const [history, undoable] = await Promise.all([
    dishHistory(db, access.merchantId, dish.id),
    permissions.canWrite ? undoableDishChange(db, access.merchantId, dish.id, { canChangePrice: permissions.canPrice }) : null,
  ]);
  const synonyms = dish.kind === "item" ? await listDishSynonyms(db, access.merchantId, dish.id) : [];
  const aiEnabled = getMenuAssistant() !== null && (await aiAssistEnabled(context));
  // R-STU-5-13 (#449): branches where a required choice ran out, so guests there cannot order this
  // item; and, for a choice, the items it is part of that it leaves unorderable. A handful of parents
  // at most, so the page stays one round of queries per branch and way of ordering.
  const parents = [...new Map(dish.usedIn.map((use) => [use.dishId, use.dishName])).entries()].slice(0, 10);
  const [shortHere, shortAbove] = await Promise.all([
    dish.groups.some((group) => group.minSelect > 0) ? choicesShortAt(db, access.merchantId, dish.id, storePrices, new Set(notSold.map((store) => store.id))) : [],
    Promise.all(
      parents.map(async ([parentId, parentName]) => ({
        parentId,
        parentName,
        stores: await choicesShortAt(db, access.merchantId, parentId, storePrices),
      })),
    ).then((list) => list.filter((entry) => entry.stores.length > 0)),
  ]);
  const guestPrice = priceRange(dish.basePrice, dish.groups.map((g) => ({ ...g, options: g.options.map((o) => ({ ...o, isActive: o.childIsActive })) })));
  // Groups of other items only: one this item already carries is not offered again.
  const reusableHere = dish.kind === "item" ? reusable.filter((group) => !group.presentOn.includes(dish.id)) : [];
  // The guest phone beside the editor, for dishes guests order directly.
  const [look, modifierRows] = dish.kind === "item"
    ? await Promise.all([getGuestLook(db, access.merchantId), loadModifierRows(db, access.merchantId, [dish.id], null)])
    : [null, null];
  // The guest menu shows a dish under the first category in menu order and takes its kind from that one
  // (loadMenuSnapshot); an option dish takes the first of its categories that is not "umum" (loadModifierRows).
  // Studio ignores category schedules here.
  const kindsOf = new Map<string, ArtKind[]>();
  for (const category of overview.categories) {
    for (const listed of category.dishes) kindsOf.set(listed.id, [...(kindsOf.get(listed.id) ?? []), category.artKind]);
  }
  const dishArt = (dishId: string): ArtKind => kindsOf.get(dishId)?.[0] ?? "umum";
  const optionArt = (dishId: string) => artKindOfCategories(kindsOf.get(dishId) ?? []);
  const preview = look && modifierRows && {
    merchantSlug: slug,
    look,
    draft: dishDraft(access.merchantId, dish, photos.find((photo) => photo.isPrimary)?.url ?? null, modifierRows, dishArt, optionArt),
  };

  const body = (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href="/admin">Beranda</Link> /{" "}
        <Link href={`/admin/m/${slug}/menu`}>Menu {access.merchantName}</Link> /{" "}
        <span>{dish.name}</span>
      </nav>
      {!permissions.canWrite && canRequestAccess && (
        <PermissionNotice label="Ubah menu" />
      )}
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
      {shortAbove.map((entry) => (
        <p key={entry.parentId} className="admin-warning" role="note">
          <Link href={`/admin/m/${slug}/menu/${entry.parentId}`}>{entry.parentName}</Link> tidak bisa dipesan di{" "}
          {entry.stores.map((store) => store.storeName).join(", ")}: pilihan wajib {entry.stores[0].groups.join(", ")} sudah habis atau
          dimatikan semua di sana.
        </p>
      ))}
      {dish.kind === "item" && (
        <nav aria-label="Bagian halaman" className="studio-dish-steps">
          <a href="#details-title">1. Info &amp; harga</a>
          <a href="#photos-title">2. Foto</a>
          <a href="#groups-title">3. Pilihan tamu</a>
          <a href="#store-prices-title">4. Harga per toko</a>
          <a href="#recipe-title">5. Resep</a>
          <a href="#stock-title">6. Stok</a>
          <a href="#counter-title">7. Servana Counter</a>
        </nav>
      )}

      <section aria-labelledby="details-title" className="admin-panel">
        <h2 id="details-title">Info &amp; harga</h2>
        <AutoSaveForm
          action={updateDishAction.bind(null, slug, dish.id)}
          className="admin-form admin-form-grid"
          aria-label="Info dan harga"
          undoable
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
              placeholder="Opsional. Contoh: espresso, susu segar, gula aren."
            />
            {aiEnabled && permissions.canWrite && (
              <AiDescribeButton
                action={aiDescribeAction.bind(null, slug, dish.id)}
                textareaId="dish-description"
              />
            )}
            <details
              className="admin-details admin-span studio-english"
              open={Boolean(dish.nameEn || dish.descriptionEn) || undefined}
            >
              <summary>
                Bahasa Inggris (opsional)
                {!dish.nameEn && (
                  <span className="admin-badge studio-badge-todo">
                    Belum ada nama English
                  </span>
                )}
              </summary>
              <p className="admin-muted">
                Tampil untuk tamu yang memilih EN di menu. Kolom yang kosong
                memakai Nama atau Deskripsi di atas. Struk, kasir, dan POS tetap
                memakai Nama di atas. Kosongkan kolom untuk menghapus teks
                English yang tersimpan.
              </p>
              <input type="hidden" name="nameEnShown" value={dish.nameEn ?? ""} />
              <input type="hidden" name="descriptionEnShown" value={dish.descriptionEn ?? ""} />
              <div className="admin-form-grid">
                <label htmlFor="dish-name-en">Nama (English)</label>
                <input
                  id="dish-name-en"
                  name="nameEn"
                  defaultValue={dish.nameEn ?? ""}
                  maxLength={120}
                  autoComplete="off"
                  lang="en"
                />
                <label htmlFor="dish-description-en">Deskripsi (English)</label>
                <textarea
                  id="dish-description-en"
                  name="descriptionEn"
                  defaultValue={dish.descriptionEn ?? ""}
                  rows={3}
                  maxLength={1000}
                  lang="en"
                />
              </div>
            </details>
            <label htmlFor="dish-price">
              {dish.kind === "item" ? "Harga jual (Rp)" : "Harga sendiri (Rp)"}
            </label>
            <input
              id="dish-price"
              name="basePrice"
              inputMode="numeric"
              defaultValue={priceValue(dish.basePrice)}
              readOnly={!permissions.canPrice}
              required
              aria-describedby="dish-price-hint"
            />
            <p id="dish-price-hint" className="admin-muted admin-span">
              {dish.kind === "item"
                ? "Harga sebelum pilihan tambahan, sama di semua toko. Harga khusus per toko atau per cara pesan diatur di bagian Harga per toko."
                : "Dipakai kalau menu ini juga dijual sendiri. Sebagai pilihan, tamu membayar tambahan harga yang diatur di grup."}
            </p>
            {dish.kind === "item" && permissions.canPrice && (
              <FreePriceConfirmFor priceInputId="dish-price" wasFree={dish.basePrice === 0} />
            )}
            {overview.categories.length > 0 && (
              <fieldset className="admin-span">
                <legend>Tampil di kategori</legend>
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
              Tampilkan di menu semua toko
            </label>
            <details
              className="admin-details admin-span studio-pos-codes"
              open={Boolean(dish.sku || dish.plu) || undefined}
            >
              <summary>Kode kasir &amp; POS</summary>
              <p className="admin-muted">
                Isi kalau toko memakai mesin kasir atau POS lain.
                Kodenya harus sama persis dengan kode menu di POS itu supaya
                pesanan masuk ke menu yang benar. Boleh dikosongkan.
              </p>
              <div className="admin-form-grid">
                <label htmlFor="dish-plu">Kode menu di POS</label>
                <input
                  id="dish-plu"
                  name="plu"
                  defaultValue={dish.plu ?? ""}
                  maxLength={64}
                  autoComplete="off"
                  placeholder="Contoh: KSU-001"
                />
                <label htmlFor="dish-sku">Kode barang (opsional)</label>
                <input
                  id="dish-sku"
                  name="sku"
                  defaultValue={dish.sku ?? ""}
                  maxLength={64}
                  autoComplete="off"
                />
              </div>
              <fieldset>
                <legend>Menu ini dijual sebagai</legend>
                <label className="admin-check">
                  <input
                    type="radio"
                    name="kind"
                    value="item"
                    defaultChecked={dish.kind === "item"}
                  />{" "}
                  Menu sendiri, tampil di kategori
                </label>
                <label className="admin-check">
                  <input
                    type="radio"
                    name="kind"
                    value="modifier"
                    defaultChecked={dish.kind === "modifier"}
                  />{" "}
                  Hanya pilihan di menu lain, misalnya topping
                </label>
              </fieldset>
            </details>
          </fieldset>
        </AutoSaveForm>
      </section>

      {dish.kind === "item" && (
        <DishTagsPanel
          slug={slug}
          merchantId={access.merchantId}
          dishId={dish.id}
          dishName={dish.name}
          canWrite={permissions.canWrite}
        />
      )}

      <Photos
        slug={slug}
        dishId={dish.id}
        dishName={dish.name}
        photos={photos}
        artKind={dishArt(dish.id)}
        canWrite={permissions.canWrite}
        uploadEnabled={getObjectStorage() !== null}
      />

      <section aria-labelledby="groups-title">
        <h2 id="groups-title">Pilihan tamu</h2>
        <p className="admin-muted">
          Pilihan yang tamu ambil saat memesan menu ini, dikelompokkan per grup.
          Contoh: grup Level gula yang wajib dipilih satu, dan grup Topping yang
          boleh dilewati, paling banyak dua.
        </p>
        {dish.groups.length > 0 && (
          <p className="studio-price-range" role="note">
            Dengan harga jual{" "}
            {formatIdr(dish.basePrice)}, tamu membayar{" "}
            <strong>
              {guestPrice.min === guestPrice.max
                ? formatIdr(guestPrice.min)
                : `${formatIdr(guestPrice.min)} sampai ${formatIdr(guestPrice.max)}`}
            </strong>{" "}
            per porsi, tergantung pilihannya.
            {storePrices.some((row) => row.price !== null) &&
              " Toko atau cara pesan dengan harga khusus di bagian Harga per toko bisa berbeda."}
          </p>
        )}
        {shortHere.map((store) => (
          <p key={store.storeId} className="admin-warning" role="note">
            {store.everywhere ? `Tamu ${store.storeName} tidak bisa memesan ${dish.name}` : `Di sebagian cara pesan ${store.storeName}, tamu tidak bisa memesan ${dish.name}`}:
            semua pilihan di {store.groups.join(", ")} sedang habis atau dimatikan di cabang ini. Nyalakan salah satu pilihannya
            lagi, atau jadikan grupnya boleh dilewati.
          </p>
        ))}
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
        {permissions.canWrite && reusableHere.length > 0 && (
          <details className="admin-details studio-new-group" open={dish.groups.length === 0}>
            <summary>Pakai grup pilihan yang sudah ada</summary>
            <ActionForm action={copyGroupsAction.bind(null, slug, dish.id)} resetOnSave className="admin-form">
              <ReusableGroupPicker groups={reusableHere} canPrice={permissions.canPrice} />
              <div>
                <SubmitButton>Pakai grup yang dipilih</SubmitButton>
              </div>
            </ActionForm>
          </details>
        )}
        {permissions.canWrite && (
          <details className="admin-details studio-new-group" open={dish.groups.length === 0 && reusableHere.length === 0}>
            <summary>Tambah grup pilihan</summary>
            <ActionForm
              action={createGroupAction.bind(null, slug, dish.id)}
              resetOnSave
              className="admin-form admin-form-grid"
            >
              <GroupFields idPrefix="new-group" />
              <OptionRowsField canPrice={permissions.canPrice} />
              <div className="admin-span">
                <SubmitButton>Simpan grup dan pilihannya</SubmitButton>
              </div>
            </ActionForm>
          </details>
        )}
      </section>

      <StorePrices
        slug={slug}
        dishId={dish.id}
        basePrice={dish.basePrice}
        showPrice={dish.kind === "item"}
        rows={storePrices}
        notSold={notSold}
        canPrice={permissions.canPrice}
        canAvailability={hasPermission(access, "menu.availability")}
        canChangeWhereSold={hasPermission(access, SELL_AT_STORE_PERMISSION)}
      />

      <RecipeSection db={db} access={access} slug={slug} dish={dish} />

      {dish.kind === "item" && (
        <section aria-labelledby="stock-title" className="admin-panel">
          <h2 id="stock-title">Stok</h2>
          <p className="admin-muted">
            Nyalakan untuk menu yang dijual per buah, misalnya minuman kaleng atau
            roti. Setiap penjualan mengurangi stok, dan menu tampil habis saat stok
            0. Menu yang dibuat saat dipesan, seperti kopi, biasanya tidak perlu.
          </p>
          {canStock ? (
            <ActionForm
              action={setTrackStockAction.bind(null, slug, dish.id)}
              className="admin-form"
            >
              <label className="studio-switch">
                <input
                  type="checkbox"
                  name="trackStock"
                  defaultChecked={dish.trackStock}
                />
                <span className="studio-switch-track" aria-hidden="true" />
                <span>
                  Hitung stok {dish.name}
                  <span className="studio-switch-help">
                    Stok awal 0. Setelah menyala, catat stok masuk di halaman Stok.
                  </span>
                </span>
              </label>
              <div>
                <SubmitButton variant="quiet">Simpan</SubmitButton>
              </div>
            </ActionForm>
          ) : (
            <p className="admin-muted">
              {dish.trackStock ? "Stok dihitung." : "Stok tidak dihitung."}
            </p>
          )}
          {dish.trackStock && stock.length > 0 && (
            <ul className="studio-stock-mini">
              {stock.map((row) => (
                <li key={row.storeId}>
                  <span>{row.storeName}</span>
                  <strong data-state={row.state}>
                    {stockLine(row.state, row.qtyOnHand)}
                  </strong>
                  {canStock && row.state !== "not_sold" && (
                    <Link href={`/admin/m/${slug}/stock?store=${row.storeId}`}>
                      Catat stok
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {dish.kind === "item" && (
        <section aria-labelledby="counter-title" className="admin-panel">
          <h2 id="counter-title">Servana Counter</h2>
          <p className="admin-muted">
            Cara {dish.name} tampil dan dijual di kasir. Tidak mengubah menu tamu, kecuali harga terbuka
            yang membuat item ini hanya dijual di kasir.
          </p>
          <AutoSaveForm
            action={saveDishCounterSettingsAction.bind(null, slug, dish.id)}
            className="admin-form admin-form-grid"
            aria-label="Servana Counter"
          >
            <fieldset disabled={disabled} className="admin-fieldset">
              <DishCounterFields
                dishName={dish.name}
                basePrice={dish.basePrice}
                openPrice={dish.openPrice}
                counterColor={dish.counterColor}
                canPrice={permissions.canPrice}
                disabled={disabled}
              />
            </fieldset>
          </AutoSaveForm>
        </section>
      )}

      {dish.kind === "item" && (
        <section aria-labelledby="synonyms-title" className="admin-panel">
          <h2 id="synonyms-title">Nama lain untuk Kak Servi</h2>
          <p className="admin-muted" id="synonyms-help">
            Kata yang biasa dipakai tamu untuk {dish.name}, misalnya singkatannya. Kalau tamu menulisnya di chat Kak Servi,
            Kak Servi membacanya sebagai {dish.name}. Pisahkan dengan koma, paling banyak {MAX_SYNONYMS}. Satu kata hanya
            boleh untuk satu menu. Nama yang diawali nama menu ini, seperti &quot;es teh&quot; untuk &quot;Es Teh Manis&quot;,
            boleh dan tetap aman: tamu yang menulis nama lengkap tidak jadi ganda. Berlaku di chat web; WhatsApp belum.
          </p>
          <ActionForm action={saveDishSynonymsAction.bind(null, slug, dish.id)} className="admin-form">
            <fieldset disabled={disabled} className="admin-fieldset">
              <label htmlFor="dish-synonyms">Nama lain</label>
              <textarea
                id="dish-synonyms"
                name="synonyms"
                rows={2}
                maxLength={400}
                defaultValue={synonyms.join(", ")}
                aria-describedby="synonyms-help"
                autoComplete="off"
                placeholder="Contoh: nasgor, nasi goreng biasa"
              />
              {permissions.canWrite && (
                <div>
                  <SubmitButton>Simpan nama lain</SubmitButton>
                </div>
              )}
            </fieldset>
          </ActionForm>
        </section>
      )}

      {schedule && (
        <details className="admin-panel studio-schedule">
          <summary>
            <h2 id="schedule-title">Jadwal tersedia (opsional)</h2>
            <span className="admin-muted">
              {schedule.ranges.length === 0
                ? "Selalu bisa dipesan selama toko buka"
                : "Hanya bisa dipesan di jam tertentu"}
            </span>
          </summary>
          <p className="admin-muted">
            Di luar jadwal, item ini tampil tapi tidak bisa dipesan. Jadwal per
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
            emptyText="Tanpa jadwal: item ini selalu bisa dipesan selama toko buka."
            saveLabel="Simpan jadwal"
          />
        </details>
      )}

      <section aria-labelledby="history-title" className="admin-panel">
        <h2 id="history-title">Riwayat perubahan</h2>
        {history.length === 0 ? (
          <p className="admin-muted">Belum ada perubahan tercatat.</p>
        ) : (
          <ol className="studio-history">
            {history.map((entry) => (
              <li key={entry.id}>
                <span>{entry.summary}</span>
                <small className="admin-muted">
                  <time dateTime={entry.at.toISOString()}>{historyTime.format(entry.at)}</time>
                  {entry.by ? ` oleh ${entry.by}` : ""}
                </small>
              </li>
            ))}
          </ol>
        )}
        {undoable && (
          <ActionForm action={undoDishChangeAction.bind(null, slug, dish.id, undoable.id)} confirm={`Batalkan perubahan terakhir: ${undoable.summary}?`}>
            <SubmitButton variant="quiet">Batalkan perubahan terakhir</SubmitButton>
          </ActionForm>
        )}
      </section>

      {permissions.canWrite && (
        <section aria-labelledby="danger-title" className="admin-panel">
          <h2 id="danger-title">Hapus item menu</h2>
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
  const editor = (
    <AutoSaveProvider
      undo={undoable ? undoDishChangeAction.bind(null, slug, dish.id, undoable.id) : null}
      undoLabel={undoable?.summary}
      version={history[0]?.id ?? "none"}
    >
      {body}
    </AutoSaveProvider>
  );
  return preview ? <DishPreviewLayout setup={preview}>{editor}</DishPreviewLayout> : editor;
}
