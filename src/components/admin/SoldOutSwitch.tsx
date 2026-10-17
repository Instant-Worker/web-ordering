"use client";

import { ActionForm } from "./ActionForm";
import type { ActionState } from "./action-state";

/**
 * One item's "Habis" switch on the Stok page (#188). Flipping it saves at once, for every channel of
 * the store; a refusal is announced under it and the switch shows the saved state again on reload.
 */
export function SoldOutSwitch({
  action,
  storeId,
  dishId,
  name,
  soldOut,
  mixed,
  disabled,
}: {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  storeId: string;
  dishId: string;
  name: string;
  soldOut: boolean;
  mixed: boolean;
  disabled: boolean;
}) {
  return (
    <ActionForm action={action} className="studio-soldout" announceSaved={false} aria-label={`Ketersediaan ${name}`}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="dishId" value={dishId} />
      <span className="studio-soldout-name">
        <strong>{name}</strong>
        {mixed && <small className="admin-muted">Habis di sebagian cara pesan</small>}
      </span>
      <label className="studio-switch">
        <input
          type="checkbox"
          role="switch"
          name="soldOut"
          defaultChecked={soldOut}
          disabled={disabled}
          onChange={(event) => event.currentTarget.form?.requestSubmit()}
        />
        <span className="studio-switch-track" aria-hidden="true" />
        Habis<span className="admin-visually-hidden">: {name}</span>
      </label>
    </ActionForm>
  );
}
