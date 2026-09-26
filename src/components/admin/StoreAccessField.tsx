"use client";

import { useState } from "react";

interface StoreAccessFieldProps {
  stores: { id: string; name: string }[];
  /** Null means every store. */
  value: string[] | null;
  /** False when the staff manager is limited to some stores and can only give those. */
  allowAll: boolean;
  disabled?: boolean;
}

/** Every store, or a chosen few. The store chips appear only when "Semua toko" is off. */
export function StoreAccessField({ stores, value, allowAll, disabled }: StoreAccessFieldProps) {
  const [everyStore, setEveryStore] = useState(allowAll && value === null);
  const chosen = new Set(value ?? (stores.length === 1 ? [stores[0].id] : []));
  return (
    <fieldset className="studio-store-access" disabled={disabled}>
      <legend>Toko</legend>
      {allowAll && (
        <label className="studio-switch">
          <input type="checkbox" name="allStores" checked={everyStore} onChange={(event) => setEveryStore(event.target.checked)} />
          <span className="studio-switch-track" aria-hidden="true" />
          Semua toko, termasuk toko baru nanti
        </label>
      )}
      {!everyStore && (
        <div className="studio-chip-row studio-reveal">
          {stores.map((store) => (
            <label key={store.id} className="studio-check-chip">
              <input type="checkbox" name="storeIds" value={store.id} defaultChecked={chosen.has(store.id)} />
              <span>{store.name}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
