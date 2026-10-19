"use client";

import { useActionState } from "react";
import type { CardState } from "./setup-actions";

/** "Sembunyikan" or "Tampilkan lagi" for the setup card, with the server's refusal shown, never silent (#336). */
export function CardVisibilityButton({
  action,
  label,
  className,
  children,
}: {
  action: (state: CardState) => Promise<CardState>;
  label: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const [state, submit, pending] = useActionState(action, {});
  return (
    <form className={className} action={submit}>
      {children}
      <button type="submit" className="setup-go-quiet" disabled={pending}>
        {label}
      </button>
      {state.error && (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
