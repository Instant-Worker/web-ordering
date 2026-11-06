"use client";

import { useActionState } from "react";
import { answerUnsubscribe, type UnsubscribeFormState } from "./actions";

/** The page's sentence for each state; it opens with the result, so a guest who pressed by mistake or twice still reads it. */
export function statusLine(state: UnsubscribeFormState, merchantName: string): string {
  if (state.blocked === "bounced") return `Alamat emailmu menolak email kami, jadi ${merchantName} tidak mengirim email lagi ke alamat ini.`;
  if (state.blocked === "complaint")
    return `Kamu pernah menandai email kami sebagai spam, jadi email promo dari ${merchantName} tidak dikirim lagi. Email soal akun tetap dikirim.`;
  if (state.answered === "undo" && state.subscribed) return `Sudah aktif lagi. Kamu akan menerima email promo dari ${merchantName}.`;
  if (state.subscribed) return `Kamu masih menerima email promo dari ${merchantName}.`;
  if (state.answered === "withdraw") return `Sudah berhenti. Kamu tidak akan menerima email promo dari ${merchantName} lagi. Email soal akun tetap dikirim.`;
  return `Kamu sudah berhenti. Kamu tidak menerima email promo dari ${merchantName}, dan tidak ada yang perlu kamu lakukan. Email soal akun tetap dikirim.`;
}

/**
 * Confirm, then undo: the page answers in place, and the answer is read out to screen readers. After a
 * spam complaint or a hard bounce promos stay off whatever consent says, so the page offers no undo.
 */
export function UnsubscribeForm({
  token,
  merchantName,
  orderHref = null,
  initial,
}: {
  token: string;
  merchantName: string;
  /** The merchant's ordering page, where Poin saya is (#916); the way back when there is no undo here. */
  orderHref?: string | null;
  initial: UnsubscribeFormState;
}) {
  const [state, action, pending] = useActionState(answerUnsubscribe.bind(null, token), initial);
  return (
    <form action={action} style={{ display: "grid", gap: 10 }} aria-busy={pending}>
      <p role="status" className={state.subscribed || state.blocked ? "admin-muted" : undefined}>
        {statusLine(state, merchantName)}
      </p>
      {state.subscribed && (
        <button type="submit" name="answer" value="withdraw" className="admin-button" disabled={pending}>
          Berhenti terima email promo
        </button>
      )}
      {!state.subscribed && state.canUndo && !state.blocked && (
        <button type="submit" name="answer" value="undo" className="admin-button admin-button-quiet" disabled={pending}>
          Salah tekan? Aktifkan lagi
        </button>
      )}
      {!state.subscribed && !state.canUndo && !state.blocked && orderHref && (
        <a className="admin-button admin-button-quiet" href={orderHref} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", textAlign: "center", padding: "10px 18px", textDecoration: "none" }}>
          Mau menerima lagi? Buka Poin saya di {merchantName}
        </a>
      )}
      {state.error && (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
