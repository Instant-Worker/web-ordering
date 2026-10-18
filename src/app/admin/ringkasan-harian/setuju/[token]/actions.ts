"use server";

import { getDb } from "@/server/db/client";
import { answerConsent } from "@/server/owner-summary/settings";

export interface ConsentState {
  answer?: "accepted" | "declined";
  error?: string;
}

export async function answerSummaryConsent(token: string, _prev: ConsentState, formData: FormData): Promise<ConsentState> {
  const accept = formData.get("answer") === "accept";
  if (!(await answerConsent(getDb(), token, accept))) return { error: "Link ini sudah tidak berlaku. Minta pengirim mengirim ulang konfirmasi." };
  return { answer: accept ? "accepted" : "declined" };
}
