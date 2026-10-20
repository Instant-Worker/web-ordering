"use client";

import { useActionState } from "react";
import { answerUnsubscribe, type UnsubscribeFormState } from "./actions";

/** Confirm, then undo: the page answers in place, and the answer is read out to screen readers. */
export function UnsubscribeForm({ token, merchantName, initial }: { token: string; merchantName: string; initial: UnsubscribeFormState }) {
  const [state, action, pending] = useActionState(answerUnsubscribe.bind(null, token), initial);
  return (
    <form action={action} style={{ display: "grid", gap: 10 }} aria-busy={pending}>
      <p role="status" className="admin-muted">
        {state.subscribed
          ? `Anda masih menerima email promo dari ${merchantName}.`
          : state.canUndo
            ? `Anda tidak akan menerima email promo dari ${merchantName} lagi. Email soal akun dan poin tetap dikirim.`
            : `Anda tidak menerima email promo dari ${merchantName}.`}
      </p>
      {state.subscribed && (
        <button type="submit" name="answer" value="withdraw" className="admin-button" disabled={pending}>
          Berhenti terima email promo
        </button>
      )}
      {!state.subscribed && state.canUndo && (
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
