"use client";

import QRCode from "qrcode";
import { AlertCircle, ChevronRight, Clock, ReceiptText, XCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ServingLoader } from "@/components/motion/ServingLoader";
import { checkPayment, fetchOrder } from "@/lib/ordering/guest-order";
import { formatIdr } from "@/lib/ordering/cart";
import { formatPickup } from "@/lib/ordering/pickup";
import { browserStore, rememberOrder } from "@/lib/ordering/order-history";
import { openPayment } from "@/lib/ordering/snap";
import { guestStatusView } from "@/lib/ordering/status-view";
import type { PlacedOrder } from "@/types/ordering";
import { CancelledOrder, OrderBill, PlacedOrderStatus } from "./OrderSuccessExperience";
import { PAY_BANK_NAMES } from "@/lib/payments/pay-methods";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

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
const bankLabel = (method: string) => (PAY_BANK_NAMES as Record<string, string>)[method.replace(/^va_/, "")] ?? method;

/** The QRIS of a Servana Pay payment, drawn here; the server alone decides it is paid, and this page keeps asking it. */
function PayQr({ qrString, label, hint, save }: { qrString: string; label: string; hint: string; save: string }) {
  const [drawn, setDrawn] = useState<{ text: string; url: string } | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(qrString, { margin: 1, width: 360, errorCorrectionLevel: "M" })
      .then((url) => live && setDrawn({ text: qrString, url }))
      .catch(() => live && setDrawn(null));
    return () => {
      live = false;
    };
  }, [qrString]);
  return (
    <section className="success-card" aria-label={label}>
      {drawn && drawn.text === qrString ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={drawn.url} alt={label} width={280} height={280} style={{ margin: "0 auto", maxWidth: "100%", height: "auto", background: "#fff" }} />
      ) : null}
      <p>{hint}</p>
      {drawn && drawn.text === qrString ? <a className="secondary-button" href={drawn.url} download="qris.png">{save}</a> : null}
    </section>
  );
}

/**
 * The page of an order whose payment ended (PAY-13 design): a coloured head with the reason, a card with the order and
 * the total, and the way on. `tone` only changes the colour; the words say what happened and never promise a refund or
 * that money was not taken, which only the gateway knows.
 */
function PayEnded({ tone, title, lead, orderNo, orderLabel, total, totalLabel, actions }: { tone: "failed" | "expired"; title: string; lead: string; orderNo: string; orderLabel: string; total: string; totalLabel: string; actions: React.ReactNode }) {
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
        <div><span>{totalLabel}</span><strong>{total}</strong></div>
      </section>
      <div className="pay-result__actions">{actions}</div>
    </main>
  );
}

/** A virtual account's number to copy, or a wallet's link to open the app: what the guest does next, with the steps below it. */
function PayInstruction({ method, token, redirectUrl, total, copy, bankName }: { method: string; token: string; redirectUrl: string | null; total: string; copy: ReturnType<typeof useOrder>["copy"]; bankName: string }) {
  const [copied, setCopied] = useState(false);
  const words = copy.payInstruction;
  const isVa = method.startsWith("va_");
  const steps = isVa ? words.vaSteps(bankName) : words.walletSteps;
  return (
    <section className="success-card pay-instruction" aria-label={isVa ? words.vaLabel(bankName) : words.walletLabel}>
      {isVa ? (
        <>
          <div><span>{words.vaLabel(bankName)}</span><strong className="pay-instruction__number">{token}</strong></div>
          <button
            className="secondary-button"
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(token).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              }, () => undefined);
            }}
          >
            {copied ? words.copied : words.copy}
          </button>
          <div><span>{words.amount}</span><strong>{total}</strong></div>
        </>
      ) : redirectUrl?.startsWith("https://") ? (
        <a className="primary-button" href={redirectUrl}>{words.openApp}</a>
      ) : null}
      <h2 className="pay-instruction__title">{words.howTitle}</h2>
      <ol>{steps.map((step) => <li key={step}>{step}</li>)}</ol>
    </section>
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
    return (
      <main className="success-screen">
        <ServingLoader scene="wok" label={copy.paymentWaitingTitle} />
        <h1 className="success-screen__number" aria-label={`${copy.orderNumber} ${order.orderNo}`}>{order.orderNo}</h1>
        <p className="success-screen__lead">{copy.paymentWaitingBody}</p>
        <section className="success-card" aria-label={copy.yourItems}>
          <OrderBill order={order} copy={copy} totalLabel={copy.total} />
          {deadline ? <div><span>{copy.orderStatusLabel}</span><strong>{copy.payBefore(deadline)}</strong></div> : null}
          {order.pickup ? <div><span>{copy.pickup.label}</span><strong>{formatPickup(order.pickup.at, order.pickup.timeZone, locale)}</strong></div> : null}
        </section>
        {pageFailed ? <p className="checkout-alert" role="alert">{copy.paymentPageFailed}</p> : null}
        {payment?.token && tenant.onlinePayment?.provider === "servana_pay" && payment.method && payment.method !== "qris" ? (
          <PayInstruction method={payment.method} token={payment.token} redirectUrl={payment.redirectUrl} total={formatIdr(order.grandTotal)} copy={copy} bankName={bankLabel(payment.method)} />
        ) : null}
        {payment?.token && tenant.onlinePayment?.provider === "servana_pay" && (!payment.method || payment.method === "qris") ? <PayQr qrString={payment.token} label={copy.payQrLabel(formatIdr(order.grandTotal))} hint={copy.payQrHint} save={copy.payQrSave} /> : null}
        {payment?.token && tenant.onlinePayment?.provider === "midtrans" ? (
          <button className="primary-button" type="button" onClick={() => void resume()} disabled={opening} aria-busy={opening}>
            {opening ? copy.openingPayment : copy.resumePayment} <ChevronRight size={19} aria-hidden="true" />
          </button>
        ) : null}
      </main>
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
    return (
      <PayEnded
        tone={expired ? "expired" : "failed"}
        title={expired ? copy.paymentEndedTitle.expired : copy.paymentEndedTitle.failed}
        lead={copy.paymentEndedBody}
        orderNo={order.orderNo}
        orderLabel={copy.orderNumber}
        total={formatIdr(order.grandTotal)}
        totalLabel={copy.total}
        actions={
          <>
            <button className="primary-button" type="button" onClick={again}>{copy.payAgain}</button>
            <button className="secondary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/menu`)}>{copy.checkoutV2.errorMenu}</button>
          </>
        }
      />
    );
  }

  return <PlacedOrderStatus initial={order} />;
}
