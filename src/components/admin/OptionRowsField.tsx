"use client";

import { useRef, useState } from "react";
import { Plus, X } from "lucide-react";

/**
 * The options of a new customization group, typed in one go: a name and an extra price per row.
 * Submits `optionName` and `optionPrice` in row order; empty rows are ignored by the server.
 */
export function OptionRowsField({
  canPrice,
  placeholders = ["Contoh: Normal", "Contoh: Less sugar", "Nama pilihan"],
}: {
  canPrice: boolean;
  placeholders?: string[];
}) {
  const next = useRef(placeholders.length);
  const [rows, setRows] = useState(() => placeholders.map((_, i) => i));
  const add = () => setRows((list) => [...list, next.current++]);
  const remove = (key: number) => setRows((list) => (list.length > 1 ? list.filter((k) => k !== key) : list));

  return (
    <fieldset className="studio-option-rows admin-span">
      <legend>Pilihan di grup ini</legend>
      <p className="admin-muted">
        Isi tambahan harga hanya kalau pilihan itu membuat harga naik. Kosong berarti gratis.
      </p>
      <ol>
        {rows.map((key, index) => (
          <li key={key} className="studio-option-row">
            <input
              name="optionName"
              aria-label={`Nama pilihan ${index + 1}`}
              placeholder={placeholders[index] ?? "Nama pilihan"}
              maxLength={120}
              autoComplete="off"
            />
            <span className="studio-option-price">
              <span aria-hidden="true">+Rp</span>
              <input
                name="optionPrice"
                aria-label={`Tambahan harga pilihan ${index + 1}`}
                inputMode="numeric"
                placeholder="gratis"
                readOnly={!canPrice}
              />
            </span>
            <button
              type="button"
              className="admin-button admin-button-quiet studio-icon-button"
              onClick={() => remove(key)}
              aria-label={`Hapus baris pilihan ${index + 1}`}
              disabled={rows.length === 1}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
      <button type="button" className="admin-button admin-button-quiet" onClick={add}>
        <Plus size={16} aria-hidden="true" /> Tambah baris
      </button>
    </fieldset>
  );
}
