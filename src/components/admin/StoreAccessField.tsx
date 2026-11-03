"use client";

import { distinctStoreNames } from "@/lib/stores/names";
import { useState } from "react";

interface StoreAccessFieldProps {
  stores: { id: string; name: string; code?: string }[];
  /** Null means every store. */
  value: string[] | null;
  /** False when the staff manager is limited to some stores and can only give those. */
  allowAll: boolean;
  disabled?: boolean;
  /**
   * For a new invite: nothing is chosen until the inviter picks "Semua cabang" or "Cabang tertentu",
   * and no store is ticked in advance (#188). Without it the field shows the member's current access.
   */
  explicit?: boolean;
}

/** Every store, or a chosen few. The store chips appear only for "Cabang tertentu". */
export function StoreAccessField({ stores, value, allowAll, disabled, explicit = false }: StoreAccessFieldProps) {
  const [scope, setScope] = useState<"all" | "some" | null>(explicit ? (allowAll ? null : "some") : allowAll && value === null ? "all" : "some");
  const labels = distinctStoreNames(stores.map((s) => ({ ...s, code: s.code ?? "" })));
  const chosen = new Set(explicit ? [] : (value ?? (stores.length === 1 ? [stores[0].id] : [])));
  return (
    <fieldset className="studio-store-access" disabled={disabled}>
      <legend>Cabang</legend>
      {allowAll && explicit && (
        <div className="studio-scope-choice">
          <label className="studio-check-chip">
            <input type="radio" name="allStores" value="on" required checked={scope === "all"} onChange={() => setScope("all")} />
            <span>Semua cabang, termasuk cabang baru nanti</span>
          </label>
          <label className="studio-check-chip">
            <input type="radio" name="allStores" value="off" required checked={scope === "some"} onChange={() => setScope("some")} />
            <span>Cabang tertentu</span>
          </label>
        </div>
      )}
      {allowAll && !explicit && (
        <label className="studio-switch">
          <input type="checkbox" name="allStores" checked={scope === "all"} onChange={(event) => setScope(event.target.checked ? "all" : "some")} />
          <span className="studio-switch-track" aria-hidden="true" />
          Semua cabang, termasuk cabang baru nanti
        </label>
      )}
      {scope === "some" && (
        <div className="studio-chip-row studio-reveal">
          {explicit && <p className="admin-muted">Centang cabang tempat staf ini bekerja.</p>}
          {stores.map((store) => (
            <label key={store.id} className="studio-check-chip">
              <input type="checkbox" name="storeIds" value={store.id} defaultChecked={chosen.has(store.id)} />
              <span>{labels.get(store.id)}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
