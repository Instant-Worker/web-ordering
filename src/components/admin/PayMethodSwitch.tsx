"use client";

import { useState, useTransition } from "react";
import type { ActionState } from "./action-state";

interface Props {
  label: string;
  initial: boolean;
  disabled: boolean;
  /** Saves the new value; Pay's refusal comes back as `error`. */
  save: (enabled: boolean) => Promise<ActionState>;
}

/** One method's on/off switch that saves as it is flipped, and goes back if Pay refuses. */
export function PayMethodSwitch({ label, initial, disabled, save }: Props) {
  const [on, setOn] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <div>
      <label className="studio-switch">
        <input
          type="checkbox"
          checked={on}
          disabled={disabled || pending}
          onChange={(event) => {
            const next = event.currentTarget.checked;
            setOn(next);
            setError(null);
            startTransition(async () => {
              const result = await save(next);
              if (result.error) {
                setOn(!next);
                setError(result.error);
              }
            });
          }}
        />
        <span className="studio-switch-track" aria-hidden="true" />
        <span className="admin-visually-hidden">{label}</span>
      </label>
      {error ? (
        <p className="admin-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
