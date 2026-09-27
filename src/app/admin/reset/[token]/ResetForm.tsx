"use client";

import { useActionState } from "react";
import type { ResetState } from "./actions";

export function ResetForm({ action: reset, email }: { action: (state: ResetState, formData: FormData) => Promise<ResetState>; email: string }) {
  const [state, action, pending] = useActionState<ResetState, FormData>(reset, {});
  return (
    <form action={action} className="admin-form">
      <label htmlFor="reset-email">Email</label>
      <input id="reset-email" type="email" value={email} readOnly autoComplete="username" />
      <label htmlFor="reset-password">Password baru</label>
      <input
        id="reset-password"
        name="password"
        type="password"
        required
        minLength={10}
        autoComplete="new-password"
        aria-describedby="reset-password-hint"
      />
      <small id="reset-password-hint" className="admin-muted">
        Minimal 10 karakter.
      </small>
      <label htmlFor="reset-confirm">Ulangi password baru</label>
      <input id="reset-confirm" name="confirm" type="password" required minLength={10} autoComplete="new-password" />
      {state.error ? (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      ) : null}
      <button type="submit" className="admin-button" disabled={pending}>
        {pending ? "Menyimpan…" : "Simpan password dan masuk"}
      </button>
    </form>
  );
}
