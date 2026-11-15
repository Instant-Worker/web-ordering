"use client";

import { useActionState } from "react";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { signup, type SignupState } from "../actions";

export function SignupForm() {
  const [state, action, pending] = useActionState<SignupState, FormData>(signup, {});
  const invalid = state.error ? true : undefined;
  const describedBy = state.error ? "signup-error" : undefined;

  return (
    <form action={action} className="admin-form" noValidate>
      <label htmlFor="businessName">Nama usaha</label>
      <input
        id="businessName"
        name="businessName"
        autoComplete="organization"
        required
        maxLength={120}
        defaultValue={state.values?.businessName}
        aria-invalid={invalid}
        aria-describedby={describedBy}
      />

      <label htmlFor="fullName">Nama Anda</label>
      <input
        id="fullName"
        name="fullName"
        autoComplete="name"
        required
        maxLength={120}
        defaultValue={state.values?.fullName}
        aria-invalid={invalid}
        aria-describedby={describedBy}
      />

      <label htmlFor="email">Email</label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="username"
        required
        defaultValue={state.values?.email}
        aria-invalid={invalid}
        aria-describedby={describedBy}
      />

      <label htmlFor="password">Kata sandi</label>
      <PasswordInput
        id="password"
        name="password"
        autoComplete="new-password"
        required
        minLength={10}
        aria-invalid={invalid}
        aria-describedby={describedBy ? `${describedBy} password-hint` : "password-hint"}
      />
      <p id="password-hint" className="admin-muted">
        Minimal 10 karakter.
      </p>

      {state.error ? (
        <p id="signup-error" className="admin-error" role="alert">
          {state.error}
        </p>
      ) : null}

      <button type="submit" className="admin-button" disabled={pending}>
        {pending ? "Menyiapkan toko…" : "Daftar dan lanjut"}
      </button>
    </form>
  );
}
