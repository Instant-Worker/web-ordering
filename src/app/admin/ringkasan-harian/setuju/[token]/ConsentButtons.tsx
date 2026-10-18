"use client";

import { useActionState } from "react";
import { answerSummaryConsent, type ConsentState } from "./actions";

/** "Setuju" or "Tolak", answered once; the answer replaces the buttons. */
export function ConsentButtons({ token }: { token: string }) {
  const [state, action, pending] = useActionState(answerSummaryConsent.bind(null, token), {} as ConsentState);
  if (state.answer) {
    return (
      <p role="status" className="admin-saved">
        {state.answer === "accepted" ? "Terima kasih. Ringkasan harian akan dikirim ke nomor ini." : "Baik, nomor ini tidak akan menerima ringkasan harian."}
      </p>
    );
  }
  return (
    <form action={action} style={{ display: "grid", gap: 10 }} aria-busy={pending}>
      <button type="submit" name="answer" value="accept" className="admin-button" disabled={pending}>
        Setuju
      </button>
      <button type="submit" name="answer" value="decline" className="admin-button admin-button-quiet" disabled={pending}>
        Tolak
      </button>
      {state.error && (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
