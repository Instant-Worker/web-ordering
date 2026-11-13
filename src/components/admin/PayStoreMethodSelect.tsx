"use client";

import { useState, useTransition } from "react";
import type { ActionState } from "./action-state";

export type StoreMethodMode = "inherit" | "on" | "off";

interface Props {
  label: string;
  initial: StoreMethodMode;
  /** What "ikuti semua toko" means right now, shown in the first option. */
  merchantWide: boolean;
  disabled: boolean;
  save: (mode: StoreMethodMode) => Promise<ActionState>;
}

/** One store's setting of a method: follow the merchant-wide switch, or on / off for this store. Saves on change, goes back if Pay refuses. */
export function PayStoreMethodSelect({ label, initial, merchantWide, disabled, save }: Props) {
  const [mode, setMode] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <div>
      <select
        aria-label={label}
        value={mode}
        disabled={disabled || pending}
        onChange={(event) => {
          const next = event.currentTarget.value as StoreMethodMode;
          const before = mode;
          setMode(next);
          setError(null);
          startTransition(async () => {
            const result = await save(next);
            if (result.error) {
              setMode(before);
              setError(result.error);
            }
          });
        }}
      >
        <option value="inherit">Ikuti semua toko ({merchantWide ? "aktif" : "nonaktif"})</option>
        <option value="on">Aktif di toko ini</option>
        <option value="off">Nonaktif di toko ini</option>
      </select>
      {error ? (
        <p className="admin-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
