"use client";

import { AlertCircle, Clock, ReceiptText, XCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ServingLoader } from "@/components/motion/ServingLoader";
import { cancelPayment, checkPayment, fetchOrder, refreshPayment } from "@/lib/ordering/guest-order";
import { formatIdr } from "@/lib/ordering/cart";
import { browserStore, rememberOrder } from "@/lib/ordering/order-history";
import { openPayment } from "@/lib/ordering/snap";
import { guestStatusView } from "@/lib/ordering/status-view";
import type { PlacedOrder } from "@/types/ordering";
import { CancelledOrder, PlacedOrderStatus } from "./OrderSuccessExperience";
import { CardPay } from "./CardPay";
import { useOrder } from "./OrderProvider";
import { PayLeaveGuard, type PayLeaveKind, type PayLeaveResult } from "./PayLeaveGuard";
import { PayWaiting, payMethodName, type ManualCheckAnswer } from "./PayWaiting";
import { useMotionRouter } from "./RouteTransition";
import { payMethodOf } from "@/lib/payments/pay-methods";

/** How often the page asks the server to check a payment that is still open. */
const CHECK_MS = 4_000;

/**
 * The live status of one order, at `/order/{merchant}/status/{orderId}`. The payment gateway sends the
 * guest here, and checkout comes here after the payment page closes. While the order waits for payment
 * the page asks the server to check it with the gateway; what the browser or the gateway's page said
 * never counts (ADR-034). Once paid it shows the order as the kitchen has it. When the counter took
 * the order over after its payment time (`pay_at_counter`), it shows the order with "pay at the
 * cashier", as for an order paid at the counter.
 */
/**
 * The page of an order whose payment ended (PAY-13 design): a coloured head with the reason, a card with the order and
 * the total, and the way on. `tone` only changes the colour; the words say what happened and never promise a refund or
 * that money was not taken, which only the gateway knows.
 */
function PayEnded({ tone, title, lead, orderNo, orderLabel, rows, total, totalLabel, notice, actions }: { tone: "failed" | "expired"; title: string; lead: string; orderNo: string; orderLabel: string; rows: { label: string; value: string }[]; total: string; totalLabel: string; notice: string; actions: React.ReactNode }) {
  const Icon = tone === "expired" ? Clock : AlertCircle;
  return (
    <main className={`pay-result pay-result--${tone}`}>
      <header className="pay-result__head">
        <span className="pay-result__badge" aria-hidden="true"><Icon size={38} /></span>
        <h1>{title}</h1>
        <p>{lead}</p>
      </header>
      <section className="pay-result__card">
        <div><span>{orderLabel}</span><strong>{orderNo}</strong></div>
        {rows.map((row) => <div key={row.label}><span>{row.label}</span><strong>{row.value}</strong></div>)}
        <div><span>{totalLabel}</span><strong>{total}</strong></div>
      </section>
      <p className="pay-result__notice" role="note">{notice}</p>
      <div className="pay-result__actions">{actions}</div>
    </main>
  );
}

export function OrderStatusExperience({ orderId }: { orderId: string }) {
  const { tenant, placedOrder, cart, copy, locale, clearCart, restartCheckout } = useOrder();
  const router = useMotionRouter();
  const [order, setOrder] = useState<PlacedOrder | null>(placedOrder?.id === orderId ? placedOrder : null);
  const [missing, setMissing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [pageFailed, setPageFailed] = useState(false);
  const cleared = useRef(false);

  const check = useCallback(async () => {
    const result = await checkPayment(tenant.slug, orderId);
    if (result.ok) {
      setOrder(result.value);
      return;
    }
    if (result.error.code === "not_found") {
      // Maybe not a payment order at all: read it plainly before calling it missing.
      const plain = await fetchOrder(tenant.slug, orderId);
      if (plain) setOrder(plain);
      else setMissing(true);
    }
  }, [tenant.slug, orderId]);

  // "Saya sudah bayar": the server asks the gateway now. The order it answers with is what the page shows, so a payment
  // the gateway has settled turns the page by itself; nothing here decides that.
  const checkNow = useCallback(async (): Promise<ManualCheckAnswer> => {
    const result = await refreshPayment(tenant.slug, orderId);
    if (!result.ok) return result.error.code === "rate_limited" ? "limited" : "failed";
    setOrder(result.value.order);
    return result.value.outcome === "paid" ? "paid" : result.value.outcome === "pending" ? "pending" : "ended";
  }, [tenant.slug, orderId]);

  // Only an order still waiting for its online payment is checked with the gateway. One the counter
  // took over (`pay_at_counter`) is followed by PlacedOrderStatus instead.
  const view = order ? guestStatusView(order) : null;
  const waiting = !order || view === "waiting";
  useEffect(() => {
    if (!waiting || missing) return;
    const first = window.setTimeout(() => void check(), 0);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void check();
    }, CHECK_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [waiting, missing, check]);

  // A status link opened on this phone (after a payment page, or an old link) joins the phone's history.
  const orderNo = order?.orderNo;
  const placedAt = order?.placedAt;
  useEffect(() => {
    if (!orderNo) return;
    const at = placedAt ? Date.parse(placedAt) : Number.NaN;
    rememberOrder(browserStore(), { id: orderId, slug: tenant.slug, brand: tenant.name, orderNo, at: Number.isFinite(at) ? at : Date.now() }, Date.now());
  }, [orderId, orderNo, placedAt, tenant.slug, tenant.name]);

  // Paid: this cart has become an order, so it is emptied (once).
  const paid = order?.paymentStatus === "paid";
  useEffect(() => {
    if (!paid || cleared.current) return;
    cleared.current = true;
    clearCart();
  }, [paid, clearCart]);

  // The payment page left one history entry of its own (PayLeaveGuard): once the page is no longer waiting, give it back,
  // so a back press goes where the guest came from instead of landing on this same page.
  const settled = !!order && view !== "waiting";
  useEffect(() => {
    if (settled && (window.history.state as { payGuard?: boolean } | null)?.payGuard) window.history.back();
  }, [settled]);

  if (missing) {
    return (
      <main className="success-screen success-screen--empty">
        <ReceiptText size={36} aria-hidden="true" />
        <h1>{copy.orderNotFoundTitle}</h1>
        <p>{copy.orderNotFoundBody}</p>
        <button className="primary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/menu`)}>{copy.browseMenu}</button>
      </main>
    );
  }

  if (!order) {
    return (
      <main className="success-screen">
        <ServingLoader scene="cloche" label={copy.checkingPayment} />
      </main>
    );
  }

  if (view === "waiting") {
    const payment = order.payment;
    const deadline = payment?.expiresAt
      ? new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(payment.expiresAt))
      : null;
    const resume = async () => {
      if (!payment?.token || !tenant.onlinePayment || opening) return;
      setOpening(true);
      setPageFailed(false);
      const opened = await openPayment(tenant.onlinePayment, { token: payment.token, redirectUrl: payment.redirectUrl }, () => {
        setOpening(false);
        void check();
      });
      if (opened === "failed") {
        setOpening(false);
        setPageFailed(true);
      }
    };
    // A Servana Pay payment (QR, virtual account, e-wallet, card) is cancelled when the guest confirms leaving it.
    const code = payment?.method ? (payMethodOf(payment.method) ?? payment.method) : "qris";
    const leaveKind: PayLeaveKind = code.startsWith("va_") ? "va" : code.startsWith("ewallet_") || ["dana", "ovo", "shopeepay"].includes(code) ? "wallet" : code === "card" ? "card" : "qr";
    const walletName = ({ dana: "DANA", ovo: "OVO", shopeepay: "ShopeePay" } as Record<string, string>)[code.replace(/^ewallet_/, "")] ?? code.replace(/^ewallet_/, "").toUpperCase();
    const guarded = tenant.onlinePayment?.provider === "servana_pay" && !!payment?.token;
    const leave = async (): Promise<PayLeaveResult> => {
      const result = await cancelPayment(tenant.slug, orderId);
      if (!result.ok) return "failed";
      // Cancelled: the guest is sent to checkout, so the ended page never flashes. Anything else (paid first, or the order
      // stopped waiting between the last check and this tap) keeps the guest here, on the order as the server now has it.
      if (result.value.outcome !== "cancelled") {
        setOrder(result.value.order);
        return "paid";
      }
      return "cancelled";
    };
    const left = () => {
      restartCheckout();
      router.replace(cart.lines.length ? `/order/${tenant.slug}/checkout` : `/order/${tenant.slug}/menu`);
    };
    return (
      <>
      {guarded ? <PayLeaveGuard words={copy.payWait.leave} kind={leaveKind} wallet={walletName} onLeave={leave} onLeft={left} /> : null}
      <PayWaiting
        words={copy.payWait}
        storeName={tenant.name}
        orderNo={order.orderNo}
        orderLabel={copy.orderNumber}
        total={formatIdr(order.grandTotal)}
        provider={tenant.onlinePayment?.provider ?? ""}
        method={payment?.method}
        token={payment?.token}
        redirectUrl={payment?.redirectUrl}
        expiresAt={payment?.expiresAt}
        deadline={deadline}
        cardLabel={copy.cardPay.title}
        onCheck={guarded ? checkNow : undefined}
        resume={{ label: opening ? copy.openingPayment : copy.resumePayment, busy: opening, failed: pageFailed ? copy.paymentPageFailed : null, onResume: () => void resume() }}
      >
        {payment?.method === "card" && payment.token && tenant.onlinePayment?.provider === "servana_pay" ? (
          <CardPay orderId={order.id} token={payment.token} redirectUrl={payment.redirectUrl} total={formatIdr(order.grandTotal)} onSent={() => void check()} />
        ) : null}
      </PayWaiting>
      </>
    );
  }

  // The guest's payment arrived after the shop cancelled the order: it is flagged for a refund (ADR-034).
  if (view === "paid_after_cancel") {
    return (
      <main className="success-screen success-screen--empty">
        <XCircle size={36} aria-hidden="true" />
        <h1>{copy.paidAfterCancelTitle}</h1>
        <p className="success-screen__number" aria-label={`${copy.orderNumber} ${order.orderNo}`}>{order.orderNo}</p>
        <p>{copy.paidAfterCancelBody}</p>
      </main>
    );
  }

  // The guest's payment arrived after the payment time ran out and the order could not be revived (#366):
  // it waits for a refund, so the page never offers to pay again.
  // The same when the order was ended by its own payment rather than by the shop: worded without blaming the shop.
  if (view === "paid_after_expiry" || view === "paid_after_payment_end") {
    const expired = view === "paid_after_expiry";
    return (
      <main className="success-screen success-screen--empty">
        <XCircle size={36} aria-hidden="true" />
        <h1>{expired ? copy.paidAfterExpiryTitle : copy.paidAfterPaymentEndTitle}</h1>
        <p className="success-screen__number" aria-label={`${copy.orderNumber} ${order.orderNo}`}>{order.orderNo}</p>
        {/* The gateway already took it back (#489): nothing for the guest to ask at the cashier. */}
        <p>{expired ? copy.paidAfterExpiryBody : order.refundPending === 0 ? copy.paidAfterPaymentEndRefunded : copy.paidAfterPaymentEndBody}</p>
      </main>
    );
  }

  // The store cancelled it (#164): say so, with the cashier's reason, instead of a failed payment.
  if (view === "cancelled") return <CancelledOrder order={order} />;

  // Ended without payment: nothing reached the kitchen. The cart is still here, so the guest can try again.
  if (view === "ended") {
    const again = () => {
      restartCheckout();
      router.push(cart.lines.length ? `/order/${tenant.slug}/checkout` : `/order/${tenant.slug}/menu`);
    };
    const expired = order.status === "expired";
    // The guest cancelled it on the payment page (and came back to the link): said as it was, not as a failure.
    const cancelledByGuest = !expired && order.payment?.status === "cancelled";
    const method = payMethodName(order.payment?.method, copy.payWait, locale === "id" ? "Kartu" : "Card");
    const limit = order.payment?.expiresAt ? new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(order.payment.expiresAt)) : null;
    const rows = [
      ...(method ? [{ label: copy.paymentEndedRows.method, value: method }] : []),
      ...(expired && limit ? [{ label: copy.paymentEndedRows.deadline, value: limit }] : []),
    ];
    return (
      <PayEnded
        tone={expired ? "expired" : "failed"}
        title={expired ? copy.paymentEndedTitle.expired : cancelledByGuest ? copy.paymentEndedTitle.cancelled : copy.paymentEndedTitle.failed}
        lead={cancelledByGuest ? copy.paymentCancelledBody : copy.paymentEndedBody}
        orderNo={order.orderNo}
        orderLabel={copy.orderNumber}
        rows={rows}
        total={formatIdr(order.grandTotal)}
        totalLabel={copy.total}
        notice={expired ? copy.paymentEndedNotice.expired : copy.paymentEndedNotice.failed(order.orderNo)}
        actions={
          <>
            <button className="primary-button" type="button" onClick={again}>{expired ? copy.payAgain : copy.tryAgain}</button>
            <button className="secondary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/menu`)}>{copy.checkoutV2.errorMenu}</button>
          </>
        }
      />
    );
  }

  return <PlacedOrderStatus initial={order} />;
}
