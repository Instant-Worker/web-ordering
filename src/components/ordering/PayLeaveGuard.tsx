"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";
import type { OrderingCopy } from "@/lib/ordering/copy";

type Words = OrderingCopy["payWait"]["leave"];

export type PayLeaveKind = "qr" | "va" | "wallet" | "card";

/** What the server did when asked to cancel: `paid` means the order is not waiting any more (paid first, or ended), so nothing was cancelled and the guest stays. */
export type PayLeaveResult = "cancelled" | "paid" | "failed";

const GUARD = { payGuard: true };

/**
 * Holds a guest on the page of a payment still open (QR, virtual account, e-wallet, card): going back (the back
 * button, the system back or a swipe) asks first, because leaving cancels the payment so it can no longer be paid.
 * A page reload or a closed tab only gets the browser's own prompt and cancels nothing; the payment then runs out on
 * its own time. Opening an e-wallet app is not a back and is never asked about.
 *
 * It keeps one extra history entry while mounted: a back lands on the page's own entry, the guard puts the entry back
 * and asks. Nothing here decides a payment is cancelled or paid; `onLeave` asks the server and says what it answered.
 */
export function PayLeaveGuard({ words, kind, wallet, onLeave, onLeft }: { words: Words; kind: PayLeaveKind; wallet?: string; onLeave: () => Promise<PayLeaveResult>; onLeft: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const leaving = useRef(false);

  useEffect(() => {
    if (!(window.history.state as { payGuard?: boolean } | null)?.payGuard) window.history.pushState(GUARD, "");
    const onPop = () => {
      if (leaving.current) return;
      // The back landed on this page's own entry: put the guard entry back and ask.
      window.history.pushState(GUARD, "");
      setFailed(false);
      setOpen(true);
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (leaving.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, []);

  if (!open) return null;
  const place = kind === "wallet" ? words.places.wallet(wallet ?? "") : words.places[kind];

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const result = await onLeave();
    setBusy(false);
    if (result === "failed") return setFailed(true);
    setOpen(false);
    if (result === "cancelled") {
      leaving.current = true;
      onLeft();
    }
  };

  return (
    <Dialog onClose={() => !busy && setOpen(false)} role="alertdialog" scrimClassName="sheet-backdrop" className="pay-leave" container={document.querySelector<HTMLElement>(".tenant-canvas")} describedBy="pay-leave-body">
      <DialogTitle asChild><h2>{words.title(place)}</h2></DialogTitle>
      <p id="pay-leave-body">{words.body(words.things[kind])}</p>
      <p className="pay-leave__note">{words.paidNote}</p>
      {failed ? <p className="checkout-alert" role="alert">{words.failed}</p> : null}
      <div className="pay-leave__actions">
        <button className="primary-button" type="button" data-autofocus onClick={() => setOpen(false)} disabled={busy}>{words.stay}</button>
        <button className="secondary-button" type="button" onClick={() => void confirm()} disabled={busy} aria-busy={busy}>{busy ? words.busy : failed ? words.retry : words.confirm}</button>
      </div>
    </Dialog>
  );
}
