"use client";

import { useState } from "react";
import { TagChip } from "@/components/menu/TagChip";
import type { TagColor } from "@/lib/menu/tag-palette";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

interface Props {
  action: Action;
  dishName: string;
  tags: { id: string; name: string; color: TagColor }[];
  initial: string[];
  max: number;
  disabled?: boolean;
}

/** Ticks the labels on one dish. Once `max` are ticked the rest wait, since every label must fit on the card. */
export function DishTagPicker({ action, dishName, tags, initial, max, disabled }: Props) {
  const [selected, setSelected] = useState(initial);
  const full = selected.length >= max;

  return (
    <ActionForm action={action} className="admin-form" aria-label={`Label ${dishName}`}>
      <fieldset className="studio-dish-tags" disabled={disabled} aria-describedby="dish-tags-hint">
        <legend className="admin-visually-hidden">Label {dishName}</legend>
        {tags.map((tag) => {
          const checked = selected.includes(tag.id);
          return (
            <label key={tag.id} className="studio-dish-tag">
              <input
                type="checkbox"
                name="tagIds"
                value={tag.id}
                checked={checked}
                disabled={!checked && full}
                onChange={(event) =>
                  setSelected((current) => (event.target.checked ? [...current, tag.id] : current.filter((id) => id !== tag.id)))
                }
              />
              <TagChip name={tag.name} color={tag.color} />
            </label>
          );
        })}
      </fieldset>
      <p id="dish-tags-hint" className="admin-muted" aria-live="polite">
        {selected.length} dari {max} label dipilih.{full ? " Lepas satu untuk memilih yang lain." : ""}
      </p>
      {!disabled && (
        <div>
          <SubmitButton variant="quiet">Simpan label</SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}
