"use server";

import { FORM_TOO_LARGE, smallFormTooLarge } from "@/server/http/form-size";
import { getDb } from "@/server/db/client";
import { answerConsent } from "@/server/owner-summary/settings";

export interface ConsentState {
  answer?: "accepted" | "declined";
  error?: string;
}

export async function answerSummaryConsent(token: string, _prev: ConsentState, formData: FormData): Promise<ConsentState> {
  if (await smallFormTooLarge()) return { error: FORM_TOO_LARGE };
  const accept = formData.get("answer") === "accept";
  if (!(await answerConsent(getDb(), token, accept))) return { error: "Link ini sudah tidak berlaku. Minta pengirim mengirim ulang konfirmasi." };
  return { answer: accept ? "accepted" : "declined" };
}
