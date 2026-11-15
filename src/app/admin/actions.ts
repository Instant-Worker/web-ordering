"use server";

import { FORM_TOO_LARGE, smallFormTooLarge } from "@/server/http/form-size";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { PASSWORD_MAX_LENGTH, passwordProblem } from "@/server/auth/password";
import { safeNext } from "@/server/auth/next";
import { LOCKOUT_MESSAGE } from "@/server/auth/policy";
import { consumeRate, rateAvailable } from "@/server/limits";
import { createMerchantAccount } from "@/server/onboarding/service";
import { authenticate, createSession, revokeSession } from "@/server/auth/service";
import { SESSION_COOKIE, clearSessionCookie, getCurrentUser, requestMeta, setSessionCookie } from "@/server/auth/session";
import { trackServer } from "@/server/telemetry/posthog";

// Failed sign-ins and sign-ups are counted, not tied to anyone: no email goes to analytics.
const ANONYMOUS = { distinctId: "anonymous:studio" };

export interface LoginState {
  error?: string;
  email?: string;
}

export async function login(_previous: LoginState, formData: FormData): Promise<LoginState> {
  if (await smallFormTooLarge()) return { error: FORM_TOO_LARGE };
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    trackServer("studio.sign_in_failed", { reason: "missing" }, ANONYMOUS);
    return { error: "Isi email dan kata sandi.", email };
  }
  if (email.length > 320 || password.length > PASSWORD_MAX_LENGTH) {
    trackServer("studio.sign_in_failed", { reason: "invalid" }, ANONYMOUS);
    return { error: "Email atau kata sandi salah. Coba lagi, atau atur ulang kata sandi.", email };
  }

  const db = getDb();
  const meta = await requestMeta();
  const ipKey = meta.ip ?? "unknown";
  // Only failures are counted, after the attempt, so correct passwords never use up the budget.
  if (!(await rateAvailable(db, "login_ip", ipKey))) {
    trackServer("studio.sign_in_failed", { reason: "rate_limited" }, ANONYMOUS);
    return { error: "Terlalu banyak percobaan masuk dari jaringan ini. Coba lagi dalam 15 menit.", email };
  }
  const result = await authenticate(db, email, password, meta);
  if (!result.ok) {
    await consumeRate(db, "login_ip", ipKey);
    trackServer("studio.sign_in_failed", { reason: result.reason === "locked" ? "locked" : "invalid" }, ANONYMOUS);
    return {
      email,
      error:
        result.reason === "locked"
          ? LOCKOUT_MESSAGE
          : "Email atau kata sandi salah. Coba lagi, atau atur ulang kata sandi.",
    };
  }

  const session = await createSession(db, result.userId, meta);
  await setSessionCookie(session.token, session.expiresAt);
  trackServer("studio.signed_in", { method: "password" }, { distinctId: result.userId });
  redirect(safeNext(String(formData.get("next") ?? "")));
}

export async function logout(): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const user = token ? await getCurrentUser() : null;
  if (token) await revokeSession(getDb(), token);
  if (user) trackServer("studio.signed_out", {}, { distinctId: user.userId });
  await clearSessionCookie();
  redirect("/admin/login");
}

export interface SignupState {
  error?: string;
  values?: { businessName: string; fullName: string; email: string };
}

export async function signup(_previous: SignupState, formData: FormData): Promise<SignupState> {
  if (await smallFormTooLarge()) return { error: FORM_TOO_LARGE };
  const values = {
    businessName: String(formData.get("businessName") ?? "").trim().replace(/\s+/g, " "),
    fullName: String(formData.get("fullName") ?? "").trim().replace(/\s+/g, " "),
    email: String(formData.get("email") ?? "").trim(),
  };
  const password = String(formData.get("password") ?? "");

  if (!values.businessName || !values.fullName || !values.email || !password) {
    trackServer("studio.sign_up_failed", { reason: "missing" }, ANONYMOUS);
    return { error: "Isi semua kolom.", values };
  }
  if (values.businessName.length > 120 || values.fullName.length > 120) {
    trackServer("studio.sign_up_failed", { reason: "invalid" }, ANONYMOUS);
    return { error: "Nama usaha dan nama Anda maksimal 120 karakter.", values };
  }
  if (values.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) {
    trackServer("studio.sign_up_failed", { reason: "invalid" }, ANONYMOUS);
    return { error: "Format email belum benar.", values };
  }
  const problem = passwordProblem(password);
  if (problem) {
    trackServer("studio.sign_up_failed", { reason: "invalid" }, ANONYMOUS);
    return { error: problem, values };
  }

  const db = getDb();
  const meta = await requestMeta();
  // Without an address (no proxy header) every sign-up shares one bucket, which still caps a flood.
  if (!(await consumeRate(db, "signup_ip", meta.ip ?? "unknown"))) {
    trackServer("studio.sign_up_failed", { reason: "rate_limited" }, ANONYMOUS);
    return { error: "Terlalu banyak pendaftaran dari jaringan ini. Coba lagi dalam satu jam.", values };
  }
  const result = await createMerchantAccount(db, { ...values, password });
  if (!result.ok) {
    trackServer("studio.sign_up_failed", { reason: "email_taken" }, ANONYMOUS);
    return { error: "Email ini sudah terdaftar. Silakan masuk.", values };
  }
  trackServer("studio.merchant_signed_up", { merchant_id: result.merchantId }, { distinctId: result.userId, merchantId: result.merchantId });

  const session = await createSession(db, result.userId, meta);
  await setSessionCookie(session.token, session.expiresAt);
  redirect(`/admin/mulai/${result.merchantSlug}`);
}
