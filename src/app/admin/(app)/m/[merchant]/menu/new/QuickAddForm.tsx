"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { unstable_rethrow } from "next/navigation";
import { Camera, ImagePlus, X } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { DishPhone, dishNotes } from "@/components/admin/DishPreview";
import { formEntries } from "@/components/admin/PreviewShell";
import { ReusableGroupPicker } from "@/components/admin/ReusableGroupPicker";
import { FreePriceConfirm } from "@/components/admin/FreePriceConfirm";
import type { ActionState } from "@/components/admin/action-state";
import { quickAddDraft, type FormEntries } from "@/lib/menu/dish-preview";
import { PHOTO_MAX_BYTES, PHOTO_TOO_LARGE as TOO_LARGE, photoTooLarge } from "@/lib/menu/photo-upload";
import { formatPriceInput, PRICE_TOO_HIGH } from "@/lib/menu/price-input";
import type { ReusableGroup } from "@/lib/menu/reusable-groups";
import type { GuestLook } from "@/server/brand/guest-look";

const PHOTO_TYPES = "image/jpeg,image/png,image/webp,image/avif,image/gif";
/** Larger still photos are scaled down on the phone first, so they upload fast on a mobile network. */
const SHRINK_FROM_BYTES = 1.5 * 1024 * 1024;
const SHRINK_TO_PX = 2000;

/** A smaller JPEG of a large still photo, upright; null when the browser cannot read it (HEIC on some phones). */
async function shrinkPhoto(file: File): Promise<File | null> {
  if (file.type === "image/gif" || file.size < SHRINK_FROM_BYTES || typeof createImageBitmap !== "function") return null;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, SHRINK_TO_PX / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    return blob ? new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : null;
  } catch {
    return null;
  }
}


/** The value of the category radio that stands for the category typed under "+ Kategori baru". */
const NEW_CATEGORY = "new";

/**
 * Quick add on a phone (artboard f1-tambah-cepat): photo, name, price and category, with the guest's
 * menu card below following every keystroke, then one save. Reused customization groups are optional.
 */
export function QuickAddForm({
  action,
  requestId,
  merchantId,
  merchantSlug,
  look,
  categories,
  defaultCategoryId,
  groups,
  stores,
  defaultStoreId,
  canPrice,
  uploadEnabled,
}: {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  /** Sent with the form: a second tap or a retry returns the item the first one saved. */
  requestId: string;
  merchantId: string;
  merchantSlug: string;
  look: GuestLook | null;
  categories: { id: string; name: string }[];
  /** From a category card, else the category used last. */
  defaultCategoryId: string | null;
  groups: ReusableGroup[];
  /** The active branches the account manages. With more than one, the owner picks where the item shows. */
  stores: { id: string; name: string }[];
  /** From `?toko=`, else the first branch. */
  defaultStoreId: string | null;
  canPrice: boolean;
  uploadEnabled: boolean;
}) {
  const id = useId();
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  // A photo is being made smaller: the form would send the large original, so saving waits (#263).
  const [preparing, setPreparing] = useState(0);
  const picks = useRef(0);
  const [price, setPrice] = useState("");
  const [priceError, setPriceError] = useState<string | null>(null);
  const [category, setCategory] = useState(() =>
    categories.some((c) => c.id === defaultCategoryId) ? defaultCategoryId! : (categories[0]?.id ?? NEW_CATEGORY),
  );
  const [newCategory, setNewCategory] = useState(categories.length ? "" : "Menu");
  const [entries, setEntries] = useState<FormEntries>([]);
  const [freeConfirmed, setFreeConfirmed] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);

  // A dropped connection must not wipe what was typed: the form stays as it is and says so.
  const submit = useCallback(
    async (state: ActionState, formData: FormData): Promise<ActionState> => {
      if (photoTooLarge(formData)) return { error: `Belum tersimpan: ${TOO_LARGE}` };
      try {
        return await action(state, formData);
      } catch (error) {
        unstable_rethrow(error);
        return { error: "Belum tersimpan: koneksi terputus. Isian Anda masih di sini, coba simpan lagi." };
      }
    },
    [action],
  );

  useEffect(() => () => void (photoUrl && URL.revokeObjectURL(photoUrl)), [photoUrl]);

  /** The camera and the gallery are two inputs; using one empties the other so one photo is sent. */
  async function pickPhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const pick = ++picks.current;
    let file = input.files?.[0];
    for (const other of Array.from(input.form?.querySelectorAll<HTMLInputElement>('input[name="photo"]') ?? [])) {
      if (other !== input) other.value = "";
    }
    setPhotoError(null);
    if (file) {
      // Saving waits until the smaller copy is in the input, so the original is never what is sent.
      setPreparing((count) => count + 1);
      try {
        const smaller = await shrinkPhoto(file);
        // A photo picked meanwhile replaced this one: leave the input and the preview to it.
        if (pick !== picks.current) return;
        if (smaller && typeof DataTransfer === "function") {
          const transfer = new DataTransfer();
          transfer.items.add(smaller);
          input.files = transfer.files;
          file = smaller;
        }
      } finally {
        setPreparing((count) => count - 1);
      }
      if (file.size > PHOTO_MAX_BYTES) {
        input.value = "";
        file = undefined;
        setPhotoError(TOO_LARGE);
      }
    }
    setPhotoUrl(file ? URL.createObjectURL(file) : null);
  }

  function clearPhoto(event: React.MouseEvent<HTMLButtonElement>) {
    picks.current++;
    for (const input of Array.from(event.currentTarget.form?.querySelectorAll<HTMLInputElement>('input[name="photo"]') ?? [])) input.value = "";
    setPhotoUrl(null);
  }

  // The guest card follows the form once per frame, whatever changed in it.
  const frame = useRef<number | null>(null);
  const read = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const form = formRef.current?.querySelector("form");
      if (!form) return;
      const next = formEntries(form);
      setEntries((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    });
  }, []);
  const draft = useMemo(() => quickAddDraft(merchantId, entries, groups, photoUrl), [merchantId, entries, groups, photoUrl]);
  const defaultName = categories.find((c) => c.id === defaultCategoryId)?.name;
  const typedName = entries.find(([key]) => key === "name")?.[1].trim() ?? "";
  const free = canPrice && price !== "" && Number(price.replace(/\D/g, "")) === 0;
  // The save button says what is still missing instead of failing after a tap.
  const missing = preparing > 0
    ? "Menyiapkan foto…"
    : !typedName
    ? "Isi nama dulu"
    : canPrice && price === ""
      ? "Isi harga dulu"
      : free && !freeConfirmed
        ? "Pastikan gratis dulu"
        : category === NEW_CATEGORY && !newCategory.trim()
          ? "Isi nama kategori dulu"
          : null;

  return (
    <div ref={formRef} onInput={read} onChange={read} onClick={read}>
      <ActionForm action={submit} className="admin-form studio-quick-add" aria-label="Item menu baru">
        <input type="hidden" name="requestId" value={requestId} />

        {uploadEnabled && (
          <fieldset className="studio-quick-photo" data-filled={photoUrl ? true : undefined}>
            <legend>
              <span aria-hidden="true">1. </span>Foto <span className="admin-muted">boleh nanti</span>
            </legend>
            {photoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- a local blob: URL, not served by Next
              <img src={photoUrl} alt="Foto yang dipilih" />
            ) : (
              <Camera size={32} aria-hidden="true" className="studio-quick-photo-icon" />
            )}
            <div className="studio-quick-photo-actions">
              <input id={`${id}-camera`} className="studio-file-input" type="file" name="photo" accept={PHOTO_TYPES} capture="environment" onChange={pickPhoto} />
              <label htmlFor={`${id}-camera`} className="admin-button">
                <Camera size={16} aria-hidden="true" /> {photoUrl ? "Foto ulang" : "Kamera"}
              </label>
              <input id={`${id}-gallery`} className="studio-file-input" type="file" name="photo" accept={PHOTO_TYPES} onChange={pickPhoto} />
              <label htmlFor={`${id}-gallery`} className="admin-button admin-button-quiet">
                <ImagePlus size={16} aria-hidden="true" /> Galeri
              </label>
              {photoUrl && (
                <button type="button" className="admin-button admin-button-quiet" onClick={clearPhoto}>
                  <X size={16} aria-hidden="true" /> Hapus foto
                </button>
              )}
            </div>
            {photoError && (
              <p className="admin-error" role="alert">
                {photoError}
              </p>
            )}
            <label className="admin-check">
              <input type="checkbox" name="tidy" defaultChecked /> Rapikan cahaya dan potongan. Isi foto tidak diubah.
            </label>
          </fieldset>
        )}

        <label htmlFor={`${id}-name`}>{uploadEnabled && <span aria-hidden="true">2. </span>}Nama</label>
        <input id={`${id}-name`} name="name" required maxLength={120} autoComplete="off" enterKeyHint="next" placeholder="Misalnya Nasi Goreng" />

        <label htmlFor={`${id}-price`}>{uploadEnabled && <span aria-hidden="true">3. </span>}Harga</label>
        <div className="studio-quick-price">
          <span aria-hidden="true">Rp</span>
          <input
            id={`${id}-price`}
            name="basePrice"
            inputMode="numeric"
            autoComplete="off"
            enterKeyHint="done"
            placeholder="Misalnya 25.000"
            required
            value={canPrice ? price : "0"}
            readOnly={!canPrice}
            onChange={(event) => {
              const next = formatPriceInput(event.target.value);
              // Too many digits: keep the price as it was rather than cut the number short.
              setPriceError(next === null ? `${PRICE_TOO_HIGH} Harga sebelumnya tetap.` : null);
              if (next !== null) setPrice(next);
            }}
            aria-invalid={priceError ? true : undefined}
            aria-describedby={priceError ? `${id}-price-error ${id}-price-hint` : `${id}-price-hint`}
          />
        </div>
        {priceError ? (
          <p id={`${id}-price-error`} className="admin-field-error" role="alert">
            {priceError}
          </p>
        ) : null}
        <p id={`${id}-price-hint`} className="admin-muted">
          {canPrice ? "Harga jual dalam rupiah. Wajib diisi." : "Hanya akun dengan izin harga yang bisa mengisi harga."}
        </p>
        {canPrice && free && (
          <FreePriceConfirm checked={freeConfirmed} onChange={setFreeConfirmed} />
        )}

        <fieldset className="studio-quick-section">
          <legend>
            {uploadEnabled && <span aria-hidden="true">4. </span>}Kategori
            {defaultName && <span className="admin-muted"> terakhir dipakai: {defaultName}</span>}
          </legend>
          <div className="studio-chips">
            {categories.map((c) => (
              <label key={c.id}>
                <input type="radio" name="categoryIds" value={c.id} checked={category === c.id} onChange={() => setCategory(c.id)} />
                <span>{c.name}</span>
              </label>
            ))}
            <label>
              <input type="radio" name="categoryIds" value={NEW_CATEGORY} checked={category === NEW_CATEGORY} onChange={() => setCategory(NEW_CATEGORY)} />
              <span>+ Kategori baru</span>
            </label>
          </div>
          {category === NEW_CATEGORY && (
            <>
              <label htmlFor={`${id}-new-category`}>Nama kategori baru</label>
              <input
                id={`${id}-new-category`}
                name="newCategory"
                required
                maxLength={120}
                autoComplete="off"
                placeholder="Misalnya Sarapan"
                value={newCategory}
                onChange={(event) => setNewCategory(event.target.value)}
              />
            </>
          )}
        </fieldset>

        {stores.length > 1 ? (
          <fieldset className="studio-quick-section">
            <legend>Tampil di cabang</legend>
            <div className="studio-chips">
              {stores.map((s) => (
                <label key={s.id}>
                  <input type="radio" name="storeId" value={s.id} defaultChecked={s.id === defaultStoreId} required />
                  <span>{s.name}</span>
                </label>
              ))}
            </div>
            <p className="admin-muted">
              Cabang lain yang sudah ada tidak menjual item ini sampai Anda menyalakannya di editor. Cabang yang dibuat nanti langsung
              menjualnya.
            </p>
          </fieldset>
        ) : (
          defaultStoreId && <input type="hidden" name="storeId" value={defaultStoreId} />
        )}

        {groups.length > 0 && (
          <details className="admin-details studio-quick-section">
            <summary>Pakai pilihan tamu yang sudah ada (opsional)</summary>
            <ReusableGroupPicker groups={groups} canPrice={canPrice} />
          </details>
        )}

        {look && (
          <section className="studio-quick-preview" aria-labelledby={`${id}-preview`}>
            <h2 id={`${id}-preview`}>Pratinjau di menu tamu</h2>
            <DishPhone merchantSlug={merchantSlug} look={look} draft={draft} screen="card" locale="id" />
            {dishNotes(draft).map((note) => (
              <p key={note} className="admin-muted">
                {note}
              </p>
            ))}
          </section>
        )}

        <div className="studio-quick-actions">
          <SubmitButton disabled={missing !== null}>{missing ?? "Simpan dan tampilkan"}</SubmitButton>
          <p className="admin-muted">Pilihan tamu, deskripsi, dan harga per cabang bisa diatur nanti di editor.</p>
        </div>
      </ActionForm>
    </div>
  );
}
