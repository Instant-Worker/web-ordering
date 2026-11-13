"use client";

import { useState } from "react";
import { normalizeHex } from "@/lib/brand/palette";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;
type Key = "primaryColor" | "secondaryColor" | "accentColor";

const FIELDS: { key: Key; label: string; hint: string }[] = [
  { key: "primaryColor", label: "Warna utama", hint: "Tombol, harga, dan tanda pilihan." },
  { key: "secondaryColor", label: "Warna kedua", hint: "Bilah keranjang dan latar gelap." },
  { key: "accentColor", label: "Warna aksen", hint: "Label unggulan dan sorotan kecil." },
];

/** A store's own colours (ADR-118). An empty field follows the brand; the swatch shows what guests will see. */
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
  const shown = (key: Key) => normalizeHex(values[key]) ?? brandColors[key];
  return (
    <ActionForm action={action} className="admin-form" aria-label="Warna cabang">
      <input type="hidden" name="storeId" value={storeId} />
      <div className="studio-color-grid">
        {FIELDS.map(({ key, label, hint }) => {
          const valid = values[key].trim() === "" || normalizeHex(values[key]) !== null;
          return (
            <div className="studio-color-field" key={key}>
              <span className="studio-color-swatch" style={{ background: shown(key) }}>
                <input
                  type="color"
                  value={shown(key)}
                  disabled={disabled}
                  aria-label={`${label}, pemilih warna`}
                  onChange={(event) => setValues({ ...values, [key]: event.target.value })}
                />
              </span>
              <label>
                <strong>{label}</strong>
                <small>{hint}</small>
                <input
                  name={key}
                  value={values[key]}
                  maxLength={7}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={`Ikuti brand (${brandColors[key]})`}
                  aria-invalid={!valid}
                  disabled={disabled}
                  onChange={(event) => setValues({ ...values, [key]: event.target.value })}
                />
              </label>
            </div>
          );
        })}
      </div>
      {!disabled && (
        <div className="studio-form-actions">
          <button
            type="button"
            className="admin-button admin-button-quiet"
            onClick={() => setValues({ primaryColor: "", secondaryColor: "", accentColor: "" })}
          >
            Ikuti warna brand
          </button>
          <SubmitButton>Simpan warna</SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}

