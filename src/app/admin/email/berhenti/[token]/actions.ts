"use server";

import { crmDb } from "@/server/crm/db";
import { changeConsentByToken, type EmailBlock } from "@/server/crm/unsubscribe";
import { getDb } from "@/server/db/client";
import { FORM_TOO_LARGE, smallFormTooLarge } from "@/server/http/form-size";

export interface UnsubscribeFormState {
  subscribed?: boolean;
  canUndo?: boolean;
  blocked?: EmailBlock;
  /** What the guest just pressed, so the page can say "Sudah berhenti" instead of describing a state it did not change. */
  answered?: "withdraw" | "undo";
  error?: string;
}

/** "Berhenti terima" or "Batalkan" from the unsubscribe page; open without a session, so size first (D10). */
export async function answerUnsubscribe(token: string, _prev: UnsubscribeFormState, formData: FormData): Promise<UnsubscribeFormState> {
  if (await smallFormTooLarge()) return { error: FORM_TOO_LARGE };
  const action = formData.get("answer") === "undo" ? "undo" : "withdraw";
  const state = await changeConsentByToken(crmDb(getDb()), token, action, "page", new Date());
  if (!state) return { error: "Tautan ini tidak berlaku. Buka lagi dari email terbaru." };
  return { subscribed: state.subscribed, canUndo: state.canUndo, blocked: state.blocked, answered: action };
}
