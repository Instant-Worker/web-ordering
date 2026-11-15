"use client";

import { GUEST_ITEM_NOTE_MAX } from "@/lib/ordering/guest-order";
import { useOrder } from "./OrderProvider";

/**
 * The guest's note on one dish, in the dish sheet and in the cart (#367): capped at the number the
 * server checks, with a counter read together with the field.
 */
export function NoteField({
  id,
  value,
  onChange,
  autoFocus = false,
  onKeyDown,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const { copy } = useOrder();
  return (
    <div className="note-field">
      <label htmlFor={id}>{copy.noteLabel}</label>
      <textarea
        id={id}
        value={value}
        maxLength={GUEST_ITEM_NOTE_MAX}
        onChange={(event) => onChange(event.target.value)}
        placeholder={copy.notePlaceholder}
        aria-describedby={`${id}-count`}
        autoFocus={autoFocus}
        onKeyDown={onKeyDown}
      />
      <span id={`${id}-count`}>
        {value.length}/{GUEST_ITEM_NOTE_MAX}
      </span>
    </div>
  );
}
