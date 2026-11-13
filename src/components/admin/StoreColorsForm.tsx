"use client";

import { useId, useState, type CSSProperties } from "react";
import { brandPalette, normalizeHex } from "@/lib/brand/palette";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;
type Key = "primaryColor" | "secondaryColor" | "accentColor";

const FIELDS: { key: Key; label: string; hint: string }[] = [
  { key: "primaryColor", label: "Warna utama", hint: "Tombol, harga, dan tanda pilihan." },
  { key: "secondaryColor", label: "Warna kedua", hint: "Bilah keranjang dan latar gelap." },
  { key: "accentColor", label: "Warna aksen", hint: "Label unggulan dan sorotan kecil. Hanya untuk isian, tidak untuk teks." },
];

/**
 * A store's own colours (ADR-119). An empty field follows the brand. The strip below the fields runs the
 * same palette function as the server, so it shows what guests get, including the darker shade the
 * primary takes when white text on it would not read.
 */
export function StoreColorsForm({
  action,
  storeId,
  brandColors,
  initial,
  disabled,
}: {
  action: Action;
  storeId: string;
  /** The colours the store's brand has, shown when a field is empty. */
  brandColors: Record<Key, string>;
  /** What the store has saved; an empty string follows the brand. */
  initial: Record<Key, string>;
  disabled?: boolean;
}) {
  const [values, setValues] = useState(initial);
  const id = useId();
  const own = (key: Key) => normalizeHex(values[key]);
  const shown = (key: Key) => own(key) ?? brandColors[key];
  const palette = brandPalette({ primary: shown("primaryColor"), secondary: shown("secondaryColor"), accent: shown("accentColor") });
  const set = (key: Key, value: string) => setValues({ ...values, [key]: value });
  return (
    <ActionForm action={action} className="admin-form" aria-label="Warna cabang">
      <input type="hidden" name="storeId" value={storeId} />
      {disabled && <p className="admin-muted">Anda tidak punya izin mengubah warna cabang.</p>}
      <div className="studio-color-grid">
        {FIELDS.map(({ key, label, hint }) => {
          const empty = values[key].trim() === "";
          const valid = empty || own(key) !== null;
          const errorId = `${id}-${key}-galat`;
          return (
            <div className="studio-color-field" key={key}>
              <span className="studio-color-swatch" style={{ background: shown(key) }}>
                <input
                  type="color"
                  value={shown(key)}
                  disabled={disabled}
                  aria-label={`${label}, pemilih warna`}
                  onChange={(event) => set(key, event.target.value)}
                />
              </span>
              <label>
                <strong>
                  {label}
                  {empty && <span className="admin-muted"> · Ikut brand</span>}
                </strong>
                <small>{hint}</small>
                <input
                  name={key}
                  value={values[key]}
                  maxLength={7}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={brandColors[key]}
                  aria-invalid={!valid}
                  aria-describedby={valid ? undefined : errorId}
                  disabled={disabled}
                  onChange={(event) => set(key, event.target.value)}
                />
                {!valid && (
                  <small id={errorId} className="studio-field-error">
                    Tulis kode warna seperti #0b6477, atau kosongkan untuk ikut brand.
                  </small>
                )}
              </label>
              {!disabled && !empty && (
                <button type="button" className="admin-button admin-button-quiet" onClick={() => set(key, "")}>
                  Ikut brand
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="studio-color-sample" aria-label="Contoh di menu tamu" role="group">
        <span className="studio-color-sample__button" style={{ background: palette.primary, color: palette.onPrimary } as CSSProperties}>
          Tambah
        </span>
        <span className="studio-color-sample__cart" style={{ background: palette.secondary, color: palette.onSecondary }}>
          Keranjang
        </span>
        <span className="studio-color-sample__tag" style={{ background: palette.accent, color: palette.onAccent }}>
          Favorit
        </span>
      </div>
      {palette.primaryAdjusted && (
        <p className="admin-muted">
          Teks dan harga di menu tamu memakai {palette.primaryText}, sedikit lebih gelap dari {palette.primary}, supaya terbaca.
        </p>
      )}
      {!disabled && (
        <div className="studio-form-actions">
          <button
            type="button"
            className="admin-button admin-button-quiet"
            onClick={() => setValues({ primaryColor: "", secondaryColor: "", accentColor: "" })}
          >
            Kosongkan semua warna
          </button>
          <SubmitButton>Simpan warna</SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}
