"use client";

import { useContext, useState } from "react";
import { ActionForm, ActionStateContext } from "./ActionForm";
import type { ActionState } from "./action-state";

type Seen = { state: ActionState; soldOut: boolean };

/**
 * The cashier's flip, kept while it saves (review of #205): dropped when the server refuses it or a
 * new saved value arrives, so the switch never shows a state that is not saved. Null: show the saved one.
 */
export function settleFlip(flipped: boolean | null, seen: Seen, now: Seen): boolean | null {
  if (now.soldOut !== seen.soldOut) return null;
  if (now.state !== seen.state && now.state.error) return null;
  return flipped;
}

/**
 * One item's "Habis" switch on the Stok page (#188). Flipping it saves at once, for every channel of
 * the store; a refusal is announced under it and the switch goes back to the saved state.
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
      <Toggle name={name} soldOut={soldOut} disabled={disabled} />
    </ActionForm>
  );
}

function Toggle({ name, soldOut, disabled }: { name: string; soldOut: boolean; disabled: boolean }) {
  const state = useContext(ActionStateContext);
  const [flipped, setFlipped] = useState<boolean | null>(null);
  const [seen, setSeen] = useState({ state, soldOut });
  if (seen.state !== state || seen.soldOut !== soldOut) {
    setSeen({ state, soldOut });
    setFlipped(settleFlip(flipped, seen, { state, soldOut }));
  }
  return (
    <label className="studio-switch">
      <input
        type="checkbox"
        role="switch"
        name="soldOut"
        checked={flipped ?? soldOut}
        disabled={disabled}
        onChange={(event) => {
          setFlipped(event.currentTarget.checked);
          event.currentTarget.form?.requestSubmit();
        }}
      />
      <span className="studio-switch-track" aria-hidden="true" />
      Habis<span className="admin-visually-hidden">: {name}</span>
    </label>
  );
}
