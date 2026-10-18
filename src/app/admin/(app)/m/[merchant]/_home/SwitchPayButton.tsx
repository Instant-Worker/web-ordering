"use client";

import { useActionState } from "react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import type { SwitchState } from "./setup-actions";

/** One tap from "bayar di kasir" to "bayar tiap pesan" once the gateway is on. */
export function SwitchPayButton({ action }: { action: (state: SwitchState) => Promise<SwitchState> }) {
  const [state, submit, pending] = useActionState(action, {});
  return (
    <form action={submit}>
      <button type="submit" className="setup-go" disabled={pending}>
        {pending ? (
          <>
            <ServingSpinner />
            Mengganti…
          </>
        ) : (
          "Ganti"
        )}
      </button>
      {state.error && (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
