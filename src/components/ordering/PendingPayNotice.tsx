"use client";

import { Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { cancelPayment, fetchOrder } from "@/lib/ordering/guest-order";
import { browserStore, historyOf, readHistory } from "@/lib/ordering/order-history";
import type { PlacedOrder } from "@/types/ordering";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

/** An online payment lasts 15 minutes plus a 3 minute grace, so an older order is never still waiting. */
const WAIT_MS = 20 * 60 * 1000;
const LOOK_AT = 3;

/**
 * Checkout's warning that this phone still has an order of this brand waiting for payment, for a guest who closed the
 * payment page without leaving through its back guard. Continue goes back to the payment page; Cancel asks the server
 * to cancel it, the same route the back guard uses, so an order that was paid first stays paid. The browser only
 * remembers which orders to ask about; the server says which one is still waiting.
 */
export function PendingPayNotice() {
  const { tenant, copy, restartCheckout } = useOrder();
  const router = useMotionRouter();
  const [waiting, setWaiting] = useState<PlacedOrder | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const words = copy.pendingPay;

  useEffect(() => {
    const now = Date.now();
    const recent = historyOf(readHistory(browserStore(), now), tenant.slug).filter((entry) => now - entry.at <= WAIT_MS).slice(0, LOOK_AT);
    let live = true;
    void Promise.all(recent.map((entry) => fetchOrder(tenant.slug, entry.id))).then((orders) => {
      const open = orders.find((order) => order?.status === "pending_payment" && order.payment?.status === "pending");
      if (live && open) setWaiting(open);
    });
    return () => {
      live = false;
    };
  }, [tenant.slug]);

  if (!waiting) return null;
  const href = `/order/${tenant.slug}/status/${waiting.id}`;

  const cancel = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const result = await cancelPayment(tenant.slug, waiting.id);
    setBusy(false);
    if (!result.ok) return setFailed(true);
    // Paid first: nothing is cancelled, so the guest goes to the order that is now paid.
    if (result.value.outcome === "paid") return router.push(href);
    restartCheckout();
    setWaiting(null);
  };

  return (
    <section className="checkout-section pending-pay" aria-labelledby="pending-pay-title">
      <Clock size={20} aria-hidden="true" />
      <div className="pending-pay__text">
        <h2 id="pending-pay-title">{words.title(waiting.orderNo)}</h2>
        <p>{words.body}</p>
        {failed ? <p className="checkout-alert" role="alert">{words.failed}</p> : null}
      </div>
      <div className="pending-pay__actions">
        <a className="primary-button" href={href} aria-label={words.resumeLabel(waiting.orderNo)}>{words.resume}</a>
        <button className="secondary-button" type="button" onClick={() => void cancel()} disabled={busy} aria-busy={busy} aria-label={words.cancelLabel(waiting.orderNo)}>{busy ? words.busy : words.cancel}</button>
      </div>
    </section>
  );
}
