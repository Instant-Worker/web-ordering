"use client";

import { useActionState } from "react";
import { acceptSignedIn, acceptWithNewAccount, type AcceptState } from "./actions";

export function NewAccountForm({ token, email, fullName }: { token: string; email: string; fullName: string | null }) {
  const [state, action, pending] = useActionState<AcceptState, FormData>(acceptWithNewAccount.bind(null, token), {});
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
      <label htmlFor="invite-password">Password</label>
      <input
        id="invite-password"
        name="password"
        type="password"
        required
        minLength={10}
        autoComplete="new-password"
        aria-describedby="invite-password-hint"
      />
      <small id="invite-password-hint" className="admin-muted">
        Minimal 10 karakter.
      </small>
      <label htmlFor="invite-confirm">Ulangi password</label>
      <input id="invite-confirm" name="confirm" type="password" required minLength={10} autoComplete="new-password" />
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

export function AcceptButton({ token }: { token: string }) {
  const [state, action, pending] = useActionState<AcceptState>(acceptSignedIn.bind(null, token), {});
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
