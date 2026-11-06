"use client";

import { useState } from "react";
import { BUZZER_DEFAULT_MAX, GUEST_BUZZER_EDIT_STATUSES, checkBuzzer } from "@/lib/ordering/buzzer";
import { changeBuzzer } from "@/lib/ordering/guest-order";
import type { PlacedOrder } from "@/types/ordering";
import { useOrder } from "./OrderProvider";

/** "Buzzer 27" on the status page, with "Ubah" until the order is ready (R-BZ-05); the server checks every change again. */
export function BuzzerLine({ order, onChanged }: { order: PlacedOrder; onChanged: (order: PlacedOrder) => void }) {
  const { tenant, copy } = useOrder();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const final = ["completed", "cancelled", "refunded", "expired"].includes(order.status);
  // The store asks for buzzer numbers but this order has none (staff released it, or the guest left it blank): say how it is called.
  if (!order.buzzerNumber) return tenant.buzzer && !final ? <div className="buzzer-line"><span>{copy.buzzerLabel}</span><strong>{copy.buzzerByCode}</strong></div> : null;
  const max = tenant.buzzerMax ?? tenant.buzzer?.max ?? BUZZER_DEFAULT_MAX;
  // Not once the store stopped asking for numbers: the order keeps its number, but changing it is for staff.
  const canEdit = Boolean(tenant.buzzer) && (GUEST_BUZZER_EDIT_STATUSES as readonly string[]).includes(order.status);

  async function save() {
    if (saving) return;
    const checked = checkBuzzer(value, "required", max);
    if (!checked.ok) {
      setError(value.trim() ? copy.buzzerRangeMsg(max) : copy.buzzerRequiredMsg);
      return;
    }
    setSaving(true);
    const result = await changeBuzzer(tenant.slug, order.id, String(checked.value));
    setSaving(false);
    if (result.ok) {
      setEditing(false);
      setError(null);
      onChanged(result.value);
      return;
    }
    const code = result.error.code;
    setError(code === "taken" ? copy.buzzerTakenMsg : code === "locked" ? copy.buzzerLocked : copy.buzzerRangeMsg(max));
  }

  return (
    <div className="buzzer-line">
      <span>{copy.buzzerLabel}</span>
      {editing ? (
        <form
          className="buzzer-line__form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <input
            id="status-buzzer"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            maxLength={4}
            value={value}
            onChange={(event) => {
              setValue(event.target.value.replace(/\D/g, ""));
              setError(null);
            }}
            aria-label={copy.buzzerLabel}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "status-buzzer-error" : undefined}
            autoFocus
          />
          <button className="text-button" type="submit" disabled={saving} aria-busy={saving}>{copy.buzzerSave}</button>
          <button className="text-button" type="button" onClick={() => { setEditing(false); setError(null); }}>{copy.buzzerCancel}</button>
          {error ? <small id="status-buzzer-error" className="text-field__hint text-field__hint--error" role="alert">{error}</small> : null}
        </form>
      ) : (
        <strong>
          {copy.buzzerOnStatus(order.buzzerNumber)}
          {canEdit ? (
            <button className="text-button" type="button" onClick={() => { setValue(String(order.buzzerNumber)); setEditing(true); }}>
              {copy.buzzerChange}
            </button>
          ) : null}
        </strong>
      )}
    </div>
  );
}
