"use client";

import { useEffect, useId, useRef, useState } from "react";
import { TagChip } from "@/components/menu/TagChip";
import { TAG_COLORS, TAG_PALETTE, type TagColor } from "@/lib/menu/tag-palette";

interface Props {
  initial?: { name: string; nameEn: string | null; color: TagColor };
  maxLength: number;
  disabled?: boolean;
}

/** Name, English name and colour of a dish label, with the chip guests will see in both languages. */
export function TagFields({ initial, maxLength, disabled }: Props) {
  const id = useId();
  const ref = useRef<HTMLFieldSetElement>(null);
  const start = { name: initial?.name ?? "", nameEn: initial?.nameEn ?? "", color: initial?.color ?? ("red" as TagColor) };
  const [draft, setDraft] = useState(start);
  const startKey = JSON.stringify(start);

  // The inputs are uncontrolled so the form's reset after an "add" clears them; the preview follows.
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const reset = () => setDraft(JSON.parse(startKey));
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, [startKey]);

  const name = draft.name.trim().replace(/\s+/g, " ");
  const nameEn = draft.nameEn.trim().replace(/\s+/g, " ");

  return (
    <fieldset ref={ref} className="admin-fieldset studio-tag-fields" disabled={disabled}>
      <label htmlFor={`${id}-name`}>Nama label</label>
      <input
        id={`${id}-name`}
        name="name"
        defaultValue={start.name}
        onChange={(event) => setDraft((d) => ({ ...d, name: event.target.value }))}
        maxLength={maxLength}
        required
        autoComplete="off"
        placeholder="Contoh: Pedas"
      />
      <label htmlFor={`${id}-name-en`}>Nama bahasa Inggris (opsional)</label>
      <input
        id={`${id}-name-en`}
        name="nameEn"
        defaultValue={start.nameEn}
        onChange={(event) => setDraft((d) => ({ ...d, nameEn: event.target.value }))}
        maxLength={maxLength}
        autoComplete="off"
        aria-describedby={`${id}-en-hint`}
        placeholder="Contoh: Spicy"
      />
      <p id={`${id}-en-hint`} className="admin-muted admin-span">
        Kosong: tamu yang memilih bahasa Inggris melihat nama Indonesia di atas.
      </p>
      <fieldset className="admin-span studio-tag-colors">
        <legend>Warna</legend>
        {TAG_COLORS.map((key) => (
          <label key={key} className="studio-tag-color">
            <input
              type="radio"
              name="color"
              value={key}
              defaultChecked={start.color === key}
              onChange={() => setDraft((d) => ({ ...d, color: key }))}
            />
            <span style={{ background: TAG_PALETTE[key].background, color: TAG_PALETTE[key].text }}>{TAG_PALETTE[key].label}</span>
          </label>
        ))}
      </fieldset>
      <div className="admin-span studio-tag-preview" aria-live="polite">
        {name ? (
          <>
            <span className="admin-muted">Di menu tamu:</span> <TagChip name={name} color={draft.color} />
            <span className="admin-muted">English:</span> <TagChip name={nameEn || name} color={draft.color} />
          </>
        ) : (
          <span className="admin-muted">Isi nama label untuk melihat tampilannya di menu tamu.</span>
        )}
      </div>
    </fieldset>
  );
}
