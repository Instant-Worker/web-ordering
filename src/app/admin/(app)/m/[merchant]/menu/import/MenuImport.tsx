"use client";

import { useActionState, useState } from "react";
import {
  ServingLoader,
  ServingSpinner,
} from "@/components/motion/ServingLoader";
import { formatIdr } from "@/lib/ordering/cart";
import type { DraftDish, MenuDraft } from "@/server/menu/draft";
import { parseRupiah } from "@/server/menu/validation";
import type { ExtractState, ImportState } from "./actions";

interface Props {
  /** Absent when AI is off on this server: the photo path is hidden, the file path stays. */
  extractAction?: (
    state: ExtractState,
    formData: FormData,
  ) => Promise<ExtractState>;
  csvAction: (state: ExtractState, formData: FormData) => Promise<ExtractState>;
  importAction: (
    state: ImportState,
    formData: FormData,
  ) => Promise<ImportState>;
  /** "home" when the import is a sign-up step: saving then opens Ringkasan. */
  next?: "home";
  /** Which source opens first. */
  source?: "photo" | "csv";
}

const noExtract = async (): Promise<ExtractState> => ({
  error: "AI belum aktif di server ini.",
});

/** Dish being reviewed: the price is kept as typed so a half-typed value is not lost. */
interface Row extends DraftDish {
  key: number;
  priceText: string;
}

function toRows(draft: MenuDraft): Row[] {
  return draft.dishes.map((dish, key) => ({
    ...dish,
    key,
    priceText: dish.price === null ? "" : String(dish.price),
  }));
}

/** A price the reader was unsure of and the owner has not picked or typed yet (mirrors priceNeedsConfirmation). */
const unsure = (row: Row) =>
  (row.priceAlternatives?.length ?? 0) > 0 &&
  row.priceConfirmed !== true &&
  row.priceText.trim() !== "";

function groupSummary(group: DraftDish["groups"][number]): string {
  const rule =
    group.minSelect === 0
      ? "opsional"
      : group.minSelect === group.maxSelect
        ? `wajib ${group.minSelect}`
        : `pilih ${group.minSelect}-${group.maxSelect}`;
  const options = group.options
    .map((o) =>
      o.priceDelta === null
        ? `${o.name} (harga tidak terbaca)`
        : o.priceDelta
          ? `${o.name} ${o.priceDelta > 0 ? "+" : "−"}${formatIdr(Math.abs(o.priceDelta))}`
          : o.name,
    )
    .join(", ");
  return `${group.name} (${rule}): ${options}`;
}

export function MenuImport({
  extractAction,
  csvAction,
  importAction,
  next,
  source,
}: Props) {
  const [extracted, extract, reading] = useActionState(
    extractAction ?? noExtract,
    {},
  );
  const [fromFile, readFile, readingFile] = useActionState(csvAction, {});
  const [saved, save, saving] = useActionState(importAction, {});
  const [rows, setRows] = useState<Row[] | null>(null);
  const [draftSource, setDraftSource] = useState<MenuDraft | undefined>(
    undefined,
  );
  const [fileSource, setFileSource] = useState<MenuDraft | undefined>(
    undefined,
  );

  // A new result, from a photo or a file, replaces the rows under review.
  if (extracted.draft && extracted.draft !== draftSource) {
    setDraftSource(extracted.draft);
    setRows(toRows(extracted.draft));
  }
  if (fromFile.draft && fromFile.draft !== fileSource) {
    setFileSource(fromFile.draft);
    setRows(toRows(fromFile.draft));
  }

  const update = (key: number, patch: Partial<Row>) =>
    setRows(
      (current) =>
        current?.map((row) => (row.key === key ? { ...row, ...patch } : row)) ??
        null,
    );
  const remove = (key: number) =>
    setRows((current) => current?.filter((row) => row.key !== key) ?? null);

  const priceProblem = (row: Row) =>
    row.priceText.trim() === "" ? null : parseRupiah(row.priceText);
  const invalid = rows?.filter((row) => {
    const parsed = priceProblem(row);
    return (parsed && !parsed.ok) || row.name.trim() === "";
  });
  const unsureCount = rows?.filter(unsure).length ?? 0;
  const unreadCount =
    rows?.filter((row) => row.priceText.trim() === "").length ?? 0;
  const categoryCount = new Set((rows ?? []).map((r) => r.category ?? "")).size;
  const payload: MenuDraft | null = rows && {
    dishes: rows.map((row) => {
      const parsed =
        row.priceText.trim() === "" ? null : parseRupiah(row.priceText);
      return {
        category: row.category,
        name: row.name,
        description: row.description,
        price: parsed && parsed.ok ? parsed.value : null,
        ...(row.priceAlternatives?.length
          ? { priceAlternatives: row.priceAlternatives }
          : {}),
        ...(row.priceConfirmed ? { priceConfirmed: true } : {}),
        groups: row.groups,
      };
    }),
  };
  const categories = [
    ...new Set(
      (rows ?? [])
        .map((r) => r.category)
        .filter((c): c is string => Boolean(c)),
    ),
  ];

  const photoForm = extractAction ? (
    <form
      action={extract}
      className="admin-panel admin-form"
      aria-busy={reading}
    >
      <label htmlFor="menu-files">
        Foto atau PDF menu (maksimal 5 file, total 10 MB)
      </label>
      <input
        id="menu-files"
        name="files"
        type="file"
        accept="image/jpeg,image/png,image/webp,application/pdf"
        multiple
        required
      />
      {reading ? (
        <ServingLoader
          scene="wok"
          size="sm"
          label="AI sedang membaca menu. Biasanya kurang dari satu menit."
        />
      ) : (
        <p
          role="status"
          aria-live="polite"
          className={extracted.error ? "admin-error" : "admin-muted"}
        >
          {extracted.error ?? ""}
        </p>
      )}
      <div>
        <button type="submit" className="admin-button" disabled={reading}>
          {reading ? (
            <>
              <ServingSpinner />
              Membaca…
            </>
          ) : rows ? (
            "Baca ulang"
          ) : (
            "Baca menu"
          )}
        </button>
      </div>
    </form>
  ) : null;
  const csvForm = (
    <form
      action={readFile}
      className="admin-panel admin-form"
      aria-busy={readingFile}
      id="csv"
    >
      <label htmlFor="menu-csv">File CSV dari Excel atau Google Sheets</label>
      <p id="menu-csv-hint" className="admin-muted">
        Baris pertama berisi judul kolom: nama, harga, kategori, deskripsi
        (kategori dan deskripsi boleh kosong). Di Excel pilih Simpan sebagai,
        lalu CSV.
      </p>
      <input
        id="menu-csv"
        name="file"
        type="file"
        accept=".csv,text/csv"
        required
        aria-describedby="menu-csv-hint"
      />
      <p
        role="status"
        aria-live="polite"
        className={fromFile.error ? "admin-error" : "admin-muted"}
      >
        {fromFile.error ?? ""}
      </p>
      <div>
        <button type="submit" className="admin-button" disabled={readingFile}>
          {readingFile ? (
            <>
              <ServingSpinner />
              Membaca…
            </>
          ) : (
            "Baca file"
          )}
        </button>
      </div>
    </form>
  );

  return (
    <>
      {source === "csv" ? csvForm : photoForm}
      {source === "csv" ? photoForm : csvForm}
      {rows && (
        <section aria-labelledby="review-title">
          <h2 id="review-title">Periksa {rows.length} item</h2>
          <p className="admin-muted">
            {categoryCount} kategori. Ubah yang salah, hapus yang tidak dijual.
            Pilihan tamu bisa diubah lagi di halaman item setelah disimpan.
          </p>
          {unsureCount + unreadCount > 0 && (
            <p className="onb-unsure-summary" role="status">
              {[
                unsureCount
                  ? `${unsureCount} harga kurang jelas: pilih atau ketik harga yang benar.`
                  : null,
                unreadCount
                  ? `${unreadCount} harga tidak terbaca: item itu disimpan nonaktif sampai harganya diisi.`
                  : null,
              ]
                .filter(Boolean)
                .join(" ")}{" "}
              Ditandai kuning.
            </p>
          )}
          <datalist id="import-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <ol className="admin-import-list">
            {rows.map((row, index) => {
              const parsed = priceProblem(row);
              const priceError = parsed && !parsed.ok ? parsed.error : null;
              const id = `dish-${row.key}`;
              return (
                <li
                  key={row.key}
                  className="admin-panel"
                  data-unsure={unsure(row) || undefined}
                  data-unread={
                    (!unsure(row) && row.priceText.trim() === "") || undefined
                  }
                >
                  <fieldset className="admin-form admin-form-grid admin-import-dish">
                    <legend className="admin-visually-hidden">
                      Item {index + 1}
                    </legend>
                    <label htmlFor={`${id}-name`}>Nama</label>
                    <input
                      id={`${id}-name`}
                      value={row.name}
                      maxLength={120}
                      aria-invalid={row.name.trim() === "" || undefined}
                      onChange={(e) =>
                        update(row.key, { name: e.target.value })
                      }
                    />
                    <label htmlFor={`${id}-price`}>Harga (Rp)</label>
                    <input
                      id={`${id}-price`}
                      inputMode="numeric"
                      value={row.priceText}
                      placeholder="Tidak tertulis"
                      aria-invalid={priceError ? true : undefined}
                      aria-describedby={
                        priceError ? `${id}-price-error` : undefined
                      }
                      // Typing the price is confirming it.
                      onChange={(e) =>
                        update(row.key, {
                          priceText: e.target.value,
                          priceConfirmed: true,
                        })
                      }
                    />
                    {unsure(row) && (
                      <div
                        className="import-unsure"
                        role="group"
                        aria-label={`Harga ${row.name} kurang jelas`}
                      >
                        <span>
                          Terbaca{" "}
                          {[row.price, ...(row.priceAlternatives ?? [])]
                            .filter((p): p is number => p !== null)
                            .map((p) => formatIdr(p))
                            .join(" atau ")}
                          ?
                        </span>
                        <div className="import-unsure-picks">
                          {[row.price, ...(row.priceAlternatives ?? [])]
                            .filter((p): p is number => p !== null)
                            .map((p) => (
                              <button
                                key={p}
                                type="button"
                                aria-pressed="false"
                                onClick={() =>
                                  update(row.key, {
                                    priceText: String(p),
                                    priceConfirmed: true,
                                  })
                                }
                              >
                                {formatIdr(p)}
                              </button>
                            ))}
                        </div>
                      </div>
                    )}
                    {priceError && (
                      <p id={`${id}-price-error`} className="admin-error">
                        {priceError}
                      </p>
                    )}
                    {row.priceText.trim() === "" ? (
                      <p className="admin-muted">
                        Harga tidak terbaca. Tanpa harga, item ini disimpan
                        nonaktif.
                      </p>
                    ) : (
                      row.groups.some((g) =>
                        g.options.some((o) => o.priceDelta === null),
                      ) && (
                        <p className="admin-muted">
                          Ada tambahan harga pilihan yang tidak terbaca. Item
                          ini disimpan nonaktif sampai Anda mengisinya.
                        </p>
                      )
                    )}
                    <label htmlFor={`${id}-category`}>Kategori</label>
                    <input
                      id={`${id}-category`}
                      list="import-categories"
                      value={row.category ?? ""}
                      maxLength={120}
                      onChange={(e) =>
                        update(row.key, {
                          category: e.target.value.trim()
                            ? e.target.value
                            : null,
                        })
                      }
                    />
                    <label htmlFor={`${id}-description`}>Deskripsi</label>
                    <textarea
                      id={`${id}-description`}
                      rows={2}
                      value={row.description ?? ""}
                      maxLength={500}
                      onChange={(e) =>
                        update(row.key, {
                          description: e.target.value.trim()
                            ? e.target.value
                            : null,
                        })
                      }
                    />
                  </fieldset>
                  {row.groups.length > 0 && (
                    <ul className="admin-import-groups">
                      {row.groups.map((group, groupIndex) => (
                        <li key={groupIndex}>
                          <span>{groupSummary(group)}</span>
                          <button
                            type="button"
                            className="admin-button admin-button-quiet"
                            aria-label={`Hapus grup ${group.name} dari ${row.name}`}
                            onClick={() =>
                              update(row.key, {
                                groups: row.groups.filter(
                                  (_, i) => i !== groupIndex,
                                ),
                              })
                            }
                          >
                            Hapus grup
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <button
                    type="button"
                    className="admin-button admin-button-quiet"
                    onClick={() => remove(row.key)}
                    aria-label={`Hapus ${row.name || `item ${index + 1}`} dari import`}
                  >
                    Hapus item
                  </button>
                </li>
              );
            })}
          </ol>

          <form action={save} className="admin-import-save">
            <input type="hidden" name="draft" value={JSON.stringify(payload)} />
            {next && <input type="hidden" name="next" value={next} />}
            <p
              role="status"
              aria-live="polite"
              className={saved.error ? "admin-error" : "admin-muted"}
            >
              {saved.error ??
                (invalid && invalid.length > 0
                  ? `Perbaiki ${invalid.length} item yang ditandai sebelum menyimpan.`
                  : unsureCount > 0
                    ? `Pastikan ${unsureCount} harga yang ditandai kuning sebelum menyimpan.`
                    : "")}
            </p>
            <button
              type="submit"
              className="admin-button"
              disabled={
                saving ||
                rows.length === 0 ||
                (invalid?.length ?? 0) > 0 ||
                unsureCount > 0
              }
            >
              {saving ? "Menyimpan…" : `Simpan ${rows.length} item`}
            </button>
          </form>
        </section>
      )}
    </>
  );
}
