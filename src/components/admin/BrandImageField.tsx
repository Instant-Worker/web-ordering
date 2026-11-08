"use client";

import { useEffect, useState } from "react";
import { ImageUp, Trash2 } from "lucide-react";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

interface Props {
  action: Action;
  /** Hidden fields that say which image this is. */
  fields: Record<string, string>;
  title: string;
  hint: string;
  currentUrl: string | null;
  /** How the image is shown: a wide logo, a square mark, a receipt strip or a wide cover. */
  shape: "wide" | "square" | "receipt" | "cover";
  disabled?: boolean;
  /** Whether "Hapus" shows; defaults to whether there is a current image. False when the current image is a built-in one. */
  removable?: boolean;
}

/** Uploads one brand image, previewing the chosen file before it is sent. */
export function BrandImageField({ action, fields, title, hint, currentUrl, shape, disabled, removable = Boolean(currentUrl) }: Props) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);
  const shown = preview ?? currentUrl;

  return (
    <ActionForm action={action} className="admin-form studio-image-field" aria-label={title}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div className="studio-image-frame" data-shape={shape} data-empty={!shown}>
        {shown ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={shown} src={shown} alt={`${title} saat ini`} />
        ) : (
          <ImageUp size={22} aria-hidden="true" />
        )}
        {preview && <span className="studio-chip" data-tone="warning">Belum diunggah</span>}
      </div>
      <div className="studio-image-meta">
        <strong>{title}</strong>
        <small>{hint}</small>
        {!disabled && (
          <div className="studio-form-actions">
            <label className="admin-button admin-button-quiet studio-file-button">
              Pilih file
              <input
                type="file"
                name="image"
                accept="image/png,image/webp,image/jpeg"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  setPreview(file ? URL.createObjectURL(file) : null);
                }}
              />
            </label>
            {preview && <SubmitButton>Unggah</SubmitButton>}
            {!preview && removable && (
              <SubmitButton variant="quiet" name="intent" value="remove" aria-label={`Hapus ${title}`}>
                <Trash2 size={16} aria-hidden="true" /> Hapus
              </SubmitButton>
            )}
          </div>
        )}
      </div>
    </ActionForm>
  );
}
