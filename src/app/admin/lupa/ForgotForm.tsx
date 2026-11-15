"use client";

import { useActionState } from "react";
import { forgotPasswordAction, type ForgotState } from "./actions";

export function ForgotForm() {
  const [state, action, pending] = useActionState<ForgotState, FormData>(forgotPasswordAction, {});

  if (state.sent) {
    return (
      <div className="admin-form" role="status">
        <div className="auth-icon" aria-hidden="true">✉</div>
        <p>
          <strong>Cek email Anda.</strong> Kalau ada akun dengan email {state.email}, tautan untuk membuat kata sandi baru sudah dikirim. Tautan punya batas waktu dan hanya bisa dipakai sekali.
        </p>
        <p className="admin-muted">Belum ada? Cek folder spam, lalu coba lagi setelah beberapa menit.</p>
      </div>
    );
  }
  return (
    <form action={action} className="admin-form" noValidate>
      <label htmlFor="forgot-email">Email</label>
      <input
        id="forgot-email"
        name="email"
        type="email"
        autoComplete="username"
        required
        defaultValue={state.email}
        aria-invalid={state.error ? true : undefined}
        aria-describedby={state.error ? "forgot-error" : undefined}
      />
      {state.error ? (
        <p id="forgot-error" className="admin-error" role="alert">
          {state.error}
        </p>
      ) : null}
      <button type="submit" className="admin-button" disabled={pending}>
        {pending ? "Mengirim…" : "Kirim tautan"}
      </button>
    </form>
  );
}
