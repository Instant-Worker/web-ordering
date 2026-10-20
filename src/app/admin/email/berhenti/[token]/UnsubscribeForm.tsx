"use client";

import { useActionState } from "react";
import { answerUnsubscribe, type UnsubscribeFormState } from "./actions";

function statusLine(state: UnsubscribeFormState, merchantName: string): string {
  if (state.blocked === "bounced") return `Alamat emailmu menolak email kami, jadi ${merchantName} tidak mengirim email lagi ke alamat ini.`;
  if (state.blocked === "complaint")
    return `Kamu pernah menandai email kami sebagai spam, jadi email promo dari ${merchantName} tidak dikirim lagi. Email soal akun dan poin tetap dikirim.`;
  if (state.subscribed) return `Kamu masih menerima email promo dari ${merchantName}.`;
  if (state.canUndo) return `Kamu tidak akan menerima email promo dari ${merchantName} lagi. Email soal akun dan poin tetap dikirim.`;
  return `Kamu tidak menerima email promo dari ${merchantName}.`;
}

/**
 * Confirm, then undo: the page answers in place, and the answer is read out to screen readers. After a
 * spam complaint or a hard bounce promos stay off whatever consent says, so the page offers no undo.
 */
export function UnsubscribeForm({ token, merchantName, initial }: { token: string; merchantName: string; initial: UnsubscribeFormState }) {
  const [state, action, pending] = useActionState(answerUnsubscribe.bind(null, token), initial);
  return (
    <form action={action} style={{ display: "grid", gap: 10 }} aria-busy={pending}>
      <p role="status" className="admin-muted">
        {statusLine(state, merchantName)}
      </p>
      {state.subscribed && (
        <button type="submit" name="answer" value="withdraw" className="admin-button" disabled={pending}>
          Berhenti terima email promo
        </button>
      )}
      {!state.subscribed && state.canUndo && !state.blocked && (
        <button type="submit" name="answer" value="undo" className="admin-button admin-button-quiet" disabled={pending}>
          Batalkan, tetap terima promo
        </button>
      )}
      {state.error && (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
