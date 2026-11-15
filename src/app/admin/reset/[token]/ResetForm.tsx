"use client";

import { useActionState } from "react";
import { PasswordInput } from "@/components/ui/PasswordInput";
import type { ResetState } from "./actions";

export function ResetForm({ action: reset, email, minLength }: { action: (state: ResetState, formData: FormData) => Promise<ResetState>; email: string; minLength: number }) {
  const [state, action, pending] = useActionState<ResetState, FormData>(reset, {});
  return (
    <form action={action} className="admin-form">
      <label htmlFor="reset-email">Email</label>
      <input id="reset-email" type="email" value={email} readOnly autoComplete="username" />
      <label htmlFor="reset-password">Kata sandi baru</label>
      <PasswordInput
        id="reset-password"
        name="password"
        required
        minLength={minLength}
        autoComplete="new-password"
        aria-describedby="reset-password-hint"
      />
      <small id="reset-password-hint" className="admin-muted">
        Minimal {minLength} karakter.
      </small>
      <label htmlFor="reset-confirm">Ulangi kata sandi baru</label>
      <PasswordInput id="reset-confirm" name="confirm" required minLength={minLength} autoComplete="new-password" />
      {state.error ? (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      ) : null}
      <button type="submit" className="admin-button" disabled={pending}>
        {pending ? "Menyimpan…" : "Simpan kata sandi dan masuk"}
      </button>
    </form>
  );
}
