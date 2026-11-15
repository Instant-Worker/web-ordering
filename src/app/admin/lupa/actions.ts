"use server";

import { createHash } from "node:crypto";
import { after } from "next/server";
import { FORM_TOO_LARGE, smallFormTooLarge } from "@/server/http/form-size";
import { normalizeEmail } from "@/server/auth/policy";
import { requestMeta } from "@/server/auth/session";
import { sendResetEmail } from "@/server/auth/reset-email";
import { hashSessionToken } from "@/server/auth/tokens";
import { configuredSender } from "@/server/crm/providers";
import { getDb } from "@/server/db/client";
import { consumeRate } from "@/server/limits";
import { SELF_RESET_TTL_MS, requestSelfPasswordReset } from "@/server/platform/people";
import { trackServer } from "@/server/telemetry/posthog";

export interface ForgotState {
  error?: string;
  /** Set once an ask was accepted. The same for a known and an unknown address. */
  sent?: boolean;
  email?: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ANONYMOUS = { distinctId: "anonymous:studio" };

/**
 * "Lupa password" for Studio and every Servana Admin role (one sign-in for all). The answer never says
 * whether the address has an account, and work on a known address runs after the answer, so response
 * time says nothing either. Asks are counted per network and per address, known or not.
 */
export async function forgotPasswordAction(_state: ForgotState, formData: FormData): Promise<ForgotState> {
  if (await smallFormTooLarge()) return { error: FORM_TOO_LARGE };
  const email = String(formData.get("email") ?? "").trim();
  if (!EMAIL.test(email) || email.length > 320) return { error: "Format email belum benar.", email };

  const db = getDb();
  const ipKey = (await requestMeta()).ip ?? "unknown";
  if (!(await consumeRate(db, "forgot_password_ip", ipKey))) {
    return { error: "Terlalu banyak permintaan dari jaringan ini. Coba lagi dalam 1 jam.", email };
  }
  // The address is hashed: rate_events never holds a mailbox.
  const emailKey = createHash("sha256").update(normalizeEmail(email)).digest("hex");
  const allowed = await consumeRate(db, "forgot_password_email", emailKey);
  trackServer("studio.password_reset_asked", { limited: !allowed }, ANONYMOUS);
  if (allowed) {
    after(async () => {
      try {
        const reset = await requestSelfPasswordReset(db, email);
        if (!reset) return;
        const sent = await sendResetEmail(configuredSender(), {
          tokenHash: hashSessionToken(reset.token),
          to: reset.email,
          fullName: reset.fullName,
          token: reset.token,
          minutes: SELF_RESET_TTL_MS / 60_000,
        });
        // Server side only, no address: tells the team that email is off or failing while the page still says "cek email".
        if (!sent) trackServer("studio.password_reset_mail_failed", {}, ANONYMOUS);
      } catch (error) {
        // Only the error's name: the message could hold the address or the link.
        console.warn(`forgot password: ${error instanceof Error ? error.name : "error"}`);
      }
    });
  }
  return { sent: true, email };
}
