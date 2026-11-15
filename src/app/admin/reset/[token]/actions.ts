"use server";

import { FORM_TOO_LARGE, smallFormTooLarge } from "@/server/http/form-size";
import { redirect } from "next/navigation";
import { PASSWORD_MAX_LENGTH } from "@/server/auth/password";
import { createSession } from "@/server/auth/service";
import { requestMeta, setSessionCookie } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { consumeRate, rateAvailable } from "@/server/limits";
import { PlatformError } from "@/server/platform/merchants";
import { redeemPasswordReset } from "@/server/platform/people";
import { trackServer } from "@/server/telemetry/posthog";

export interface ResetState {
  error?: string;
}

/** Sets the new password, signs the person out everywhere else, and signs them in here. */
export async function resetPasswordAction(token: string, _state: ResetState, formData: FormData): Promise<ResetState> {
  if (await smallFormTooLarge()) return { error: FORM_TOO_LARGE };
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  if (password.length > PASSWORD_MAX_LENGTH) return { error: "Kata sandi terlalu panjang." };
  if (password !== confirm) return { error: "Kedua kata sandi belum sama." };
  const db = getDb();
  const ipKey = (await requestMeta()).ip ?? "unknown";
  // Only refused tries are counted, so working links never use up the budget.
  if (!(await rateAvailable(db, "password_reset_ip", ipKey))) return { error: "Terlalu banyak percobaan dari jaringan ini. Coba lagi dalam 15 menit." };
  let result;
  try {
    result = await redeemPasswordReset(db, token, password);
  } catch (error) {
    if (error instanceof PlatformError) {
      await consumeRate(db, "password_reset_ip", ipKey);
      return { error: error.message };
    }
    throw error;
  }
  const session = await createSession(db, result.userId, await requestMeta());
  await setSessionCookie(session.token, session.expiresAt);
  trackServer("studio.password_reset_used", {}, { distinctId: result.userId });
  redirect("/admin");
}
