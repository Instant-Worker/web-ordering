"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { PASSWORD_MAX_LENGTH, passwordProblem } from "@/server/auth/password";
import { safeNext } from "@/server/auth/next";
import { consumeRate } from "@/server/limits";
import { createMerchantAccount } from "@/server/onboarding/service";
import { authenticate, createSession, revokeSession } from "@/server/auth/service";
import { SESSION_COOKIE, clearSessionCookie, requestMeta, setSessionCookie } from "@/server/auth/session";

export interface LoginState {
  error?: string;
  email?: string;
}

export async function login(_previous: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { error: "Isi email dan password.", email };
  }
  if (email.length > 320 || password.length > PASSWORD_MAX_LENGTH) {
    return { error: "Email atau password salah.", email };
  }

  const db = getDb();
  const meta = await requestMeta();
  const result = await authenticate(db, email, password, meta);
  if (!result.ok) {
    return {
      email,
      error:
        result.reason === "locked"
          ? "Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit."
          : "Email atau password salah.",
    };
  }

  const session = await createSession(db, result.userId, meta);
  await setSessionCookie(session.token, session.expiresAt);
  redirect(safeNext(String(formData.get("next") ?? "")));
}

export async function logout(): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (token) await revokeSession(getDb(), token);
  await clearSessionCookie();
  redirect("/admin/login");
}

export interface SignupState {
  error?: string;
  values?: { businessName: string; fullName: string; email: string };
}

export async function signup(_previous: SignupState, formData: FormData): Promise<SignupState> {
  const values = {
    businessName: String(formData.get("businessName") ?? "").trim().replace(/\s+/g, " "),
    fullName: String(formData.get("fullName") ?? "").trim().replace(/\s+/g, " "),
    email: String(formData.get("email") ?? "").trim(),
  };
  const password = String(formData.get("password") ?? "");

  if (!values.businessName || !values.fullName || !values.email || !password) {
    return { error: "Isi semua kolom.", values };
  }
  if (values.businessName.length > 120 || values.fullName.length > 120) {
    return { error: "Nama usaha dan nama Anda maksimal 120 karakter.", values };
  }
  if (values.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) {
    return { error: "Format email belum benar.", values };
  }
  const problem = passwordProblem(password);
  if (problem) return { error: problem, values };

  const db = getDb();
  const meta = await requestMeta();
  // Without an address (no proxy header) every sign-up shares one bucket, which still caps a flood.
  if (!(await consumeRate(db, "signup_ip", meta.ip ?? "unknown"))) {
    return { error: "Terlalu banyak pendaftaran dari jaringan ini. Coba lagi dalam satu jam.", values };
  }
  const result = await createMerchantAccount(db, { ...values, password });
  if (!result.ok) {
    return { error: "Email ini sudah terdaftar. Silakan masuk.", values };
  }

  const session = await createSession(db, result.userId, meta);
  await setSessionCookie(session.token, session.expiresAt);
  redirect(`/admin/m/${result.merchantSlug}/setup`);
}
