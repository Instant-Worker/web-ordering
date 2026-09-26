"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { PASSWORD_MAX_LENGTH } from "@/server/auth/password";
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
  redirect("/admin");
}

export async function logout(): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (token) await revokeSession(getDb(), token);
  await clearSessionCookie();
  redirect("/admin/login");
}
