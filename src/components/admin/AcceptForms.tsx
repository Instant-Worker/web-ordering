"use client";

import { useActionState } from "react";
import { PasswordInput } from "@/components/ui/PasswordInput";

export interface AcceptState {
  error?: string;
  fullName?: string;
}

/**
 * Accepting an invite link: a new person makes an account, someone signed in with the invited email
 * accepts. Used by staff invites and platform admin invites; each passes its own bound server actions.
 */
export function NewAccountForm({
  action: accept,
  email,
  fullName,
}: {
  action: (state: AcceptState, formData: FormData) => Promise<AcceptState>;
  email: string;
  fullName: string | null;
}) {
  const [state, action, pending] = useActionState<AcceptState, FormData>(accept, {});
  return (
    <form action={action} className="admin-form">
      <label htmlFor="invite-email">Email</label>
      <input id="invite-email" type="email" value={email} readOnly autoComplete="username" />
      <label htmlFor="invite-name">Nama Anda</label>
      <input
        id="invite-name"
        name="fullName"
        required
        maxLength={120}
        autoComplete="name"
        defaultValue={state.fullName ?? fullName ?? ""}
      />
      <label htmlFor="invite-password">Kata sandi</label>
      <PasswordInput
        id="invite-password"
        name="password"
        required
        minLength={10}
        autoComplete="new-password"
        aria-describedby="invite-password-hint"
      />
      <small id="invite-password-hint" className="admin-muted">
        Minimal 10 karakter.
      </small>
      <label htmlFor="invite-confirm">Ulangi kata sandi</label>
      <PasswordInput id="invite-confirm" name="confirm" required minLength={10} autoComplete="new-password" />
      {state.error ? (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      ) : null}
      <button type="submit" className="admin-button" disabled={pending}>
        {pending ? "Membuat akun…" : "Buat akun dan gabung"}
      </button>
    </form>
  );
}

export function AcceptButton({ action: accept }: { action: () => Promise<AcceptState> }) {
  const [state, action, pending] = useActionState<AcceptState>(accept, {});
  return (
    <form action={action} className="admin-form">
      {state.error ? (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      ) : null}
      <button type="submit" className="admin-button" disabled={pending}>
        {pending ? "Bergabung…" : "Terima undangan"}
      </button>
    </form>
  );
}
