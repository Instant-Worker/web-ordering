"use server";

import { crmDb } from "@/server/crm/db";
import { confirmEmailOptIn, type OptInLink } from "@/server/crm/email-optin";
import { getDb } from "@/server/db/client";
import { FORM_TOO_LARGE, smallFormTooLarge } from "@/server/http/form-size";

export interface ConfirmFormState {
  link?: Pick<OptInLink, "state" | "wantsPromo" | "blocked">;
  error?: string;
}

/** "Konfirmasi email" on the page the confirmation email links to (#630); open without a session, so size first (D10). */
export async function confirmEmail(token: string): Promise<ConfirmFormState> {
  if (await smallFormTooLarge()) return { error: FORM_TOO_LARGE };
  const link = await confirmEmailOptIn(crmDb(getDb()), token, new Date());
  return { link: { state: link.state, wantsPromo: link.wantsPromo, blocked: link.blocked } };
}
