"use server";

import { FORM_TOO_LARGE, smallFormTooLarge } from "@/server/http/form-size";
import { redirect } from "next/navigation";
import type { AcceptState } from "@/components/admin/AcceptForms";
import { PASSWORD_MAX_LENGTH } from "@/server/auth/password";
import { createSession } from "@/server/auth/service";
import { getCurrentUser, requestMeta, setSessionCookie } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { consumeRate } from "@/server/limits";
import { StaffError, acceptInvite } from "@/server/staff/staff";
import { trackServer } from "@/server/telemetry/posthog";

/** A new person sets their name and password; the account is made, signed in and sent to the merchant. */
export async function acceptWithNewAccount(token: string, _state: AcceptState, formData: FormData): Promise<AcceptState> {
  if (await smallFormTooLarge()) return { error: FORM_TOO_LARGE };
  const fullName = String(formData.get("fullName") ?? "");
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  if (password.length > PASSWORD_MAX_LENGTH) return { error: "Password terlalu panjang.", fullName };
  if (password !== confirm) return { error: "Kedua password belum sama.", fullName };
  const db = getDb();
  const meta = await requestMeta();
  // Accepting makes an account, so it shares sign-up's limit per network.
  if (!(await consumeRate(db, "signup_ip", meta.ip ?? "unknown"))) {
    return { error: "Terlalu banyak pendaftaran dari jaringan ini. Coba lagi dalam satu jam.", fullName };
  }
  let result;
  try {
    result = await acceptInvite(db, token, { fullName, password });
  } catch (error) {
    if (error instanceof StaffError) return { error: error.message, fullName };
    throw error;
  }
  const session = await createSession(db, result.userId, meta);
  await setSessionCookie(session.token, session.expiresAt);
  trackServer("studio.invite_accepted", { new_account: true }, { distinctId: result.userId });
  redirect(`/admin/m/${result.merchantSlug}`);
}

/** Someone already signed in with the invited email accepts it. */
export async function acceptSignedIn(token: string): Promise<AcceptState> {
  const user = await getCurrentUser();
  if (!user) redirect(`/admin/login?next=${encodeURIComponent(`/admin/invite/${token}`)}`);
  let result;
  try {
    result = await acceptInvite(getDb(), token, { userId: user.userId });
  } catch (error) {
    if (error instanceof StaffError) return { error: error.message };
    throw error;
  }
  trackServer("studio.invite_accepted", { new_account: false }, { distinctId: user.userId });
  redirect(`/admin/m/${result.merchantSlug}`);
}
