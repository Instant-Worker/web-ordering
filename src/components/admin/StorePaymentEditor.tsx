"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;
type Channel = "dine_in" | "takeaway";

export interface EditorMethod {
  code: string;
  name: string;
}

export interface EditorRow {
  code: string;
  isEnabled: boolean;
  channels: Channel[] | null;
  minAmount: number | null;
  maxAmount: number | null;
}

const CHANNELS: { id: Channel; label: string }[] = [
  { id: "dine_in", label: "Makan di tempat" },
  { id: "takeaway", label: "Bawa pulang" },
];

interface Props {
  action: Action;
  storeId: string;
  storeName: string;
  /** Methods the merchant has switched on, in display order. */
  methods: EditorMethod[];
  /** The store's own list, or null when it follows the merchant. */
  own: EditorRow[] | null;
  disabled?: boolean;
}

function startingRows(methods: EditorMethod[], own: EditorRow[] | null): EditorRow[] {
  const rows = (own ?? []).filter((row) => methods.some((m) => m.code === row.code));
  for (const method of methods) {
    if (!rows.some((row) => row.code === method.code)) {
      rows.push({ code: method.code, isEnabled: own === null, channels: null, minAmount: null, maxAmount: null });
    }
  }
  return rows;
}

/**
 * One store's payment methods: follow every method the merchant offers, or pick which ones this store
 * shows, on which channel, from which order amount, and in what order at checkout.
 */
export function StorePaymentEditor({ action, storeId, storeName, methods, own, disabled }: Props) {
  const [custom, setCustom] = useState(own !== null);
  const [rows, setRows] = useState(() => startingRows(methods, own));
  const nameOf = new Map(methods.map((m) => [m.code, m.name]));
  const update = (code: string, patch: Partial<EditorRow>) =>
    setRows((current) => current.map((row) => (row.code === code ? { ...row, ...patch } : row)));
  const move = (index: number, by: -1 | 1) =>
    setRows((current) => {
      const next = [...current];
      const target = index + by;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  const payload = custom
    ? JSON.stringify(
        rows.map((row) => ({
          ...row,
          minAmount: row.minAmount ?? "",
          maxAmount: row.maxAmount ?? "",
        })),
      )
    : "null";

  return (
    <ActionForm action={action} className="admin-form studio-pay-store" aria-label={`Pembayaran ${storeName}`}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="methods" value={payload} />
      <div className="studio-segments" role="radiogroup" aria-label={`Metode di ${storeName}`}>
        <label>
          <input type="radio" name={`mode-${storeId}`} checked={!custom} onChange={() => setCustom(false)} disabled={disabled} />
          <span>Ikut semua toko</span>
        </label>
        <label>
          <input type="radio" name={`mode-${storeId}`} checked={custom} onChange={() => setCustom(true)} disabled={disabled} />
          <span>Atur khusus toko ini</span>
        </label>
      </div>
      {!custom ? (
        <p className="studio-inherited studio-fade">
          {methods.length ? methods.map((m) => m.name).join(" · ") : "Belum ada metode aktif untuk semua toko."}
        </p>
      ) : (
        <ol className="studio-pay-rows studio-fade">
          {rows.map((row, index) => (
            <li key={row.code} className="studio-pay-row" data-enabled={row.isEnabled}>
              <div className="studio-pay-row-head">
                <label className="studio-switch">
                  <input
                    type="checkbox"
                    checked={row.isEnabled}
                    onChange={(event) => update(row.code, { isEnabled: event.target.checked })}
                    disabled={disabled}
                  />
                  <span className="studio-switch-track" aria-hidden="true" />
                  {nameOf.get(row.code)}
                </label>
                {!disabled && (
                  <span className="studio-order-buttons">
                    <button
                      type="button"
                      className="admin-button admin-button-quiet studio-icon-button"
                      aria-label={`Naikkan ${nameOf.get(row.code)}`}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="admin-button admin-button-quiet studio-icon-button"
                      aria-label={`Turunkan ${nameOf.get(row.code)}`}
                      disabled={index === rows.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown size={16} aria-hidden="true" />
                    </button>
                  </span>
                )}
              </div>
              {row.isEnabled && (
                <div className="studio-pay-row-body">
                  <fieldset>
                    <legend className="admin-visually-hidden">Cara pesan untuk {nameOf.get(row.code)}</legend>
                    {CHANNELS.map((channel) => {
                      const on = !row.channels || row.channels.includes(channel.id);
                      return (
                        <label key={channel.id} className="studio-check-chip">
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={disabled}
                            onChange={(event) => {
                              const current = row.channels ?? CHANNELS.map((c) => c.id);
                              const next = event.target.checked
                                ? [...new Set([...current, channel.id])]
                                : current.filter((c) => c !== channel.id);
                              update(row.code, { channels: next.length === CHANNELS.length ? null : next });
                            }}
                          />
                          <span>{channel.label}</span>
                        </label>
                      );
                    })}
                  </fieldset>
                  <label>
                    Mulai dari (Rp)
                    <input
                      inputMode="numeric"
                      value={row.minAmount ?? ""}
                      placeholder="Semua nominal"
                      disabled={disabled}
                      onChange={(event) => {
                        const digits = event.target.value.replace(/\D/g, "");
                        update(row.code, { minAmount: digits ? Number(digits) : null });
                      }}
                    />
                  </label>
                  <label>
                    Sampai (Rp)
                    <input
                      inputMode="numeric"
                      value={row.maxAmount ?? ""}
                      placeholder="Tanpa batas"
                      disabled={disabled}
                      onChange={(event) => {
                        const digits = event.target.value.replace(/\D/g, "");
                        update(row.code, { maxAmount: digits ? Number(digits) : null });
                      }}
                    />
                  </label>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {!disabled && (
        <div className="studio-form-actions">
          <SubmitButton aria-label={`Simpan pembayaran ${storeName}`}>Simpan pembayaran toko</SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}
