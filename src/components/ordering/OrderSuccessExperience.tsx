"use client";

import { CalendarClock, CheckCircle2, ChevronRight, ReceiptText, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { formatIdr } from "@/lib/ordering/cart";
import { track } from "@/lib/telemetry/browser";
import { fetchOrder } from "@/lib/ordering/guest-order";
import { localizeOrderItems } from "@/lib/ordering/menu-locale";
import type { OrderingCopy } from "@/lib/ordering/copy";
import { orderBill, type OrderBillInput, type OrderBillRow } from "@/lib/ordering/order-bill";
import { guestStatusView } from "@/lib/ordering/status-view";
import { formatPickup } from "@/lib/ordering/pickup";
import type { GuestTableBill, PlacedOrder } from "@/types/ordering";
import { ServingArt } from "@/components/motion/ServingLoader";
import { placedPicks } from "@/lib/ordering/customization";
import { OrderFeedback } from "./OrderFeedback";
import { PickedOptions } from "./PickedOptions";
import { BuzzerLine } from "./BuzzerLine";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";
import { artForStatus, OrderArt } from "./OrderStatusArt";
import { WinCampaignCard } from "./WinCampaignCard";

const FINAL = new Set(["completed", "cancelled", "refunded"]);
// Still with the kitchen: a steaming bowl sits beside the status until the order is ready.
const COOKING = new Set(["placed", "sent_to_pos", "pos_failed", "preparing"]);
const POLL_MS = 10_000;
// The kitchen's path as the status page draws it; the two POS states belong to old orders and read as "placed".
const STEPS = ["placed", "preparing", "ready", "completed"] as const;
const stepOf = (status: string) => (status === "sent_to_pos" || status === "pos_failed" ? "placed" : status);
const FOLD_LINES = 3;
// A refund waits for staff, which can take long (ADR-034). Its page checks every 10 s for five minutes,
// then once a minute, and stops after half an hour with a "Muat ulang" button (#483 review).
const REFUND_SLOW_AFTER_MS = 5 * 60_000;
const REFUND_SLOW_POLL_MS = 60_000;
const REFUND_STOP_AFTER_MS = 30 * 60_000;

/** A real order: its number for the cashier, and its status, refreshed while the guest waits. */
export function PlacedOrderStatus({ initial }: { initial: PlacedOrder }) {
  const { clearPlacedOrder, tenant, copy, locale } = useOrder();
  const router = useMotionRouter();
  const [order, setOrder] = useState(initial);
  // False while the last status check failed; the page keeps the last status and keeps trying.
  const [live, setLive] = useState(true);

  useEffect(() => {
    track("order.success_viewed", { channel: null, total_rupiah: initial.grandTotal, payment_status: initial.paymentStatus });
  }, [initial.id, initial.grandTotal, initial.paymentStatus]);

  // A card or QRIS refund stays pending until staff return it (ADR-034), often after the order is final;
  // the page keeps refreshing until it is returned (#480).
  const refundPending = (order.refundPending ?? 0) > 0;
  const refundOnly = FINAL.has(order.status) && refundPending;
  // Bumped by "Muat ulang" to start the refund checks over.
  const [refundRound, setRefundRound] = useState(0);
  const [refundPaused, setRefundPaused] = useState(false);
  useEffect(() => {
    if (FINAL.has(order.status) && !refundPending) return;
    const started = Date.now();
    let timer = 0;
    // A check still on its way when the page goes neither updates it nor schedules another (#500 review).
    let cancelled = false;
    const schedule = () => {
      if (cancelled) return;
      const elapsed = Date.now() - started;
      if (refundOnly && elapsed >= REFUND_STOP_AFTER_MS) {
        setRefundPaused(true);
        return;
      }
      timer = window.setTimeout(tick, refundOnly && elapsed >= REFUND_SLOW_AFTER_MS ? REFUND_SLOW_POLL_MS : POLL_MS);
    };
    const tick = async () => {
      if (document.visibilityState === "visible") {
        const next = await fetchOrder(tenant.slug, order.id);
        if (!cancelled) {
          setLive(Boolean(next));
          if (next) setOrder(next);
        }
      }
      schedule();
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [order.id, order.status, refundPending, refundOnly, refundRound, tenant.slug]);

  async function reloadRefund() {
    setRefundPaused(false);
    const next = await fetchOrder(tenant.slug, order.id);
    if (next) setOrder(next);
    setRefundRound((round) => round + 1);
  }

  // Cancelled by the store while the guest watched: the same screen as after a reload (#164).
  if (guestStatusView(order) === "cancelled") return <CancelledOrder order={order} />;
  const onBill = order.paymentStatus === "on_bill";
  // An order with nothing to pay gets no pay prompt and a plain "Total" (#524); the server decides (#534).
  const nothingDue = order.nothingDue === true;
  return (
    <main className="success-screen success-screen--status">
      <div className="success-screen__head">
      {artForStatus(order.status) ? <OrderArt kind={artForStatus(order.status)!} key={artForStatus(order.status)} /> : <span className="success-screen__seal" aria-hidden="true"><CheckCircle2 size={46} /></span>}
      <p className="eyebrow">{copy.orderReceived}</p>
      <h1 className="success-screen__number" aria-label={`${copy.orderNumber} ${order.orderNo}`}>{order.orderNo}</h1>
      <p className="success-screen__lead">
        {/* First: an Rp0 order on a bill, or settled by closing it, was never paid, so never "Lunas" (#556 N-2). */}
        {refundPending
          ? // A card or QRIS refund is pending until staff return it (ADR-034, #488): whatever the order's own status says, the guest sees this first.
            copy.orderRefundPending
          : nothingDue
          ? copy.orderNothingDue
          : order.paymentStatus === "paid"
          ? // Paid online first, it goes to the kitchen now; paid at the counter, it goes when Counter takes the money (#442); on the bill, when placed (#387).
            order.payment
            ? copy.orderReceivedPaid
            : copy.orderPaidAtCounter
          : order.paymentStatus === "refunded"
            ? copy.orderRefunded
            : order.paymentStatus === "partially_refunded"
              ? copy.orderPartlyRefunded
              : onBill && order.tableCode
              ? copy.orderReceivedBill(order.tableCode)
              : copy.orderReceivedCounter}
      </p>
      {refundOnly && refundPaused ? (
        <p className="success-screen__refund-paused" role="status">
          {copy.refundCheckPaused}{" "}
          <button className="text-button" type="button" onClick={reloadRefund}>{copy.refundCheckReload}</button>
        </p>
      ) : null}
      {order.pickup ? (
        <p className="success-screen__pickup">
          <CalendarClock size={19} aria-hidden="true" />
          <strong>{copy.pickup.at(formatPickup(order.pickup.at, order.pickup.timeZone, locale))}</strong>
        </p>
      ) : null}
      {!FINAL.has(order.status) ? <p className="success-screen__live" data-live={live}>{live ? copy.checkoutV2.statusLive : copy.checkoutV2.statusReconnecting}</p> : null}
      <StatusSteps status={order.status} />
      </div>
      <section className="success-card" aria-label={copy.yourItems}>
        <div aria-live="polite"><span>{copy.orderStatusLabel}</span><strong className="success-card__status" key={order.status}>{COOKING.has(order.status) ? <span className="sl sl--bowl sl--inline"><ServingArt scene="bowl" /></span> : null}{copy.orderStatus[order.status] ?? order.status}</strong></div>
        {order.tableCode ? <div><span>{copy.tableLabel}</span><strong>{order.tableCode}</strong></div> : null}
        <BuzzerLine order={order} onChanged={setOrder} />
        <ul className="success-card__items">
          {localizeOrderItems(order.items, locale).map((item, index) => (
            <li key={index}><span>{item.qty}× {item.name}<PickedOptions options={placedPicks(item.options, item.optionParents, item.optionQtys)} as="small" fold={{ limit: FOLD_LINES, all: copy.checkoutV2.pickedShowAll, less: copy.checkoutV2.pickedShowLess }} />{item.note ? <small className="success-card__note">{copy.itemNote(item.note)}</small> : null}</span><span>{formatIdr(item.lineTotal)}</span></li>
          ))}
        </ul>
        <OrderBill order={order} copy={copy} totalLabel={nothingDue ? copy.total : billTotalLabel(order.paymentStatus, copy)} />
      </section>
      {order.status === "completed" ? <OrderFeedback orderId={order.id} /> : null}
      {/* Only once the server has the order as paid; the card asks the server whether it may play. */}
      {order.paymentStatus === "paid" ? <WinCampaignCard orderId={order.id} /> : null}
      <button className="primary-button" type="button" onClick={() => { clearPlacedOrder(); router.push(`/order/${tenant.slug}/menu`); }}>
        {copy.newOrder} <ChevronRight size={19} aria-hidden="true" />
      </button>
    </main>
  );
}

/** Where the order is on the kitchen's path: the current step is marked, the earlier ones read as done. */
function StatusSteps({ status }: { status: string }) {
  const { copy } = useOrder();
  const at = STEPS.indexOf(stepOf(status) as (typeof STEPS)[number]);
  if (at < 0) return null;
  return (
    <ol className="status-steps" aria-label={copy.orderStatusLabel}>
      {STEPS.map((step, index) => (
        <li key={step} data-state={index < at ? "done" : index === at ? "current" : "next"} aria-current={index === at ? "step" : undefined}>
          {copy.orderStatus[step]}
        </li>
      ))}
    </ol>
  );
}

export function OrderSuccessExperience() {
  const { demoOrder, clearDemoOrder, placedOrder, tenant, copy } = useOrder();
  const router = useMotionRouter();
  const demoOrderId = placedOrder ? null : (demoOrder?.id ?? null);
  useEffect(() => {
    if (!demoOrderId) return;
    track("order.success_viewed", { channel: demoOrder?.paymentChannel ?? null, total_rupiah: demoOrder?.amountRupiah ?? null });
    // Once per order shown, not on every re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoOrderId]);

  if (placedOrder) return <PlacedOrderStatus initial={placedOrder} />;

  if (!demoOrder) {
    return (
      <main className="success-screen success-screen--empty">
        <ReceiptText size={36} aria-hidden="true" />
        <h1>{copy.noDemoTitle}</h1>
        <p>{copy.noDemoBody}</p>
        <button className="primary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/menu`)}>{copy.browseMenu}</button>
      </main>
    );
  }

  return (
    <main className="success-screen">
      <span className="success-screen__seal" aria-hidden="true"><CheckCircle2 size={46} /></span>
      <p className="eyebrow">{copy.demoComplete}</p>
      <h1>{copy.demoVerified}</h1>
      <p className="success-screen__lead">{copy.demoCompleteLead}</p>
      <section className="success-card" aria-label={copy.demoOrderDetails}>
        <div><span>{copy.orderReference}</span><strong>{demoOrder.id}</strong></div>
        <div><span>{copy.demoMethod}</span><strong>{copy.channelTitle[demoOrder.paymentChannel]}</strong></div>
        <div><span>{copy.amount}</span><strong>{formatIdr(demoOrder.amountRupiah)}</strong></div>
      </section>
      <button className="primary-button" type="button" onClick={() => { clearDemoOrder(); router.push(`/order/${tenant.slug}/menu`); }}>
        {copy.newOrder} <ChevronRight size={19} aria-hidden="true" />
      </button>
    </main>
  );
}

const BillRows = ({ rows, className }: { rows: readonly OrderBillRow[]; className: string }) => (
  <dl className={className}>
    {rows.map((row, index) => (
      <div key={`${index}-${row.label}`} data-kind={row.kind}>
        <dt>{row.label}</dt>
        <dd>{row.amount}</dd>
      </div>
    ))}
  </dl>
);

/** The total row's label: a payment word like "Lunas", else "Total"; there is no refund word, since the row shows the full amount (#387). */
function billTotalLabel(paymentStatus: string, copy: OrderingCopy): string {
  return copy.billLabel[paymentStatus] ?? copy.total;
}

/**
 * Where the total comes from (#288): the rows that add up to it, the total, then any charge already
 * inside the prices, apart so the rows above still add up (review of #291).
 */
export function OrderBill({ order, copy, totalLabel }: { order: OrderBillInput & { grandTotal: number }; copy: OrderingCopy; totalLabel: string }) {
  const bill = orderBill(order, copy);
  return (
    <>
      <BillRows rows={bill.rows} className="success-card__bill" />
      <div><span>{totalLabel}</span><strong>{formatIdr(order.grandTotal)}</strong></div>
      {bill.included.length ? <BillRows rows={bill.included} className="success-card__bill success-card__bill--included" /> : null}
    </>
  );
}

/** A cancelled order on the guest's screen: its number, that the store cancelled it, and why. */
export function CancelledOrder({ order }: { order: PlacedOrder }) {
  const { tenant, copy } = useOrder();
  const router = useMotionRouter();
  const reason = order.cancellation?.reason;
  return (
    <main className="success-screen success-screen--empty">
      <XCircle size={36} aria-hidden="true" />
      <h1>{copy.cancelledTitle}</h1>
      <p className="success-screen__number" aria-label={`${copy.orderNumber} ${order.orderNo}`}>{order.orderNo}</p>
      <p>{copy.cancelledBody}</p>
      {reason ? <p className="success-screen__lead">{copy.cancelledReason(reason)}</p> : null}
      <button className="primary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/menu`)}>{copy.browseMenu}</button>
    </main>
  );
}

/**
 * A Counter order's digital receipt (#402): the status page's look, with only what a paper receipt
 * carries. No status polling, no feedback or game card, no member or points.
 */
export function CounterReceiptView({ order, storeName, timeZone, phoneMasked }: { order: PlacedOrder; storeName: string; timeZone: string; phoneMasked: string }) {
  const { tenant, copy, locale } = useOrder();
  const router = useMotionRouter();
  const placed = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(order.placedAt));
  return (
    <main className="success-screen">
      <span className="success-screen__seal" aria-hidden="true"><ReceiptText size={46} /></span>
      <p className="eyebrow">{copy.receiptTitle}</p>
      <h1 className="success-screen__number" aria-label={`${copy.orderNumber} ${order.orderNo}`}>{order.orderNo}</h1>
      <p className="success-screen__lead">{storeName} · {placed}</p>
      <section className="success-card" aria-label={copy.yourItems}>
        {order.tableCode ? <div><span>{copy.tableLabel}</span><strong>{order.tableCode}</strong></div> : null}
        <ul className="success-card__items">
          {localizeOrderItems(order.items, locale).map((item, index) => (
            <li key={index}><span>{item.qty}× {item.name}<PickedOptions options={placedPicks(item.options, item.optionParents, item.optionQtys)} as="small" />{item.note ? <small className="success-card__note">{copy.itemNote(item.note)}</small> : null}</span><span>{formatIdr(item.lineTotal)}</span></li>
          ))}
        </ul>
        <OrderBill order={order} copy={copy} totalLabel={order.nothingDue ? copy.total : billTotalLabel(order.paymentStatus, copy)} />
      </section>
      <p className="success-screen__lead">{copy.receiptSentTo(onOneLine(phoneMasked))}</p>
      <button className="primary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/menu`)}>
        {copy.browseMenu} <ChevronRight size={19} aria-hidden="true" />
      </button>
    </main>
  );
}

/** Non-breaking space and hyphen: a masked number stays on one line at 390 px (#595). */
const onOneLine = (phone: string) => phone.replace(/ /g, "\u00a0").replace(/-/g, "\u2011");

/**
 * A table bill's digital receipt (#598): the same look as an order's, with every order on the bill, the
 * bill's total, and what was paid and how. Nothing personal: the masked number only, no staff, no points.
 */
export function BillReceiptView({
  bill,
  tableCode,
  payments,
  paidAt,
  storeName,
  timeZone,
  phoneMasked,
}: {
  bill: GuestTableBill;
  tableCode: string;
  payments: { method: string; amount: number }[];
  paidAt: string | null;
  storeName: string;
  timeZone: string;
  phoneMasked: string;
}) {
  const { tenant, copy, locale } = useOrder();
  const router = useMotionRouter();
  const inZone = (options: Intl.DateTimeFormatOptions) => (iso: string) => new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", { ...options, timeZone }).format(new Date(iso));
  const clock = inZone({ timeStyle: "short" });
  const when = paidAt ? inZone({ dateStyle: "medium", timeStyle: "short" })(paidAt) : null;
  const total = {
    subtotal: bill.subtotal,
    discounts: bill.discountTotal ? [{ name: copy.tableService.discount, code: null, amount: bill.discountTotal }] : [],
    charges: [...bill.charges.map((c) => ({ ...c, isInclusive: false })), ...bill.includedCharges.map((c) => ({ ...c, isInclusive: true }))],
    roundingAmount: bill.roundingAmount,
    grandTotal: bill.grandTotal,
  };
  return (
    <main className="success-screen">
      <span className="success-screen__seal" aria-hidden="true"><ReceiptText size={46} /></span>
      <p className="eyebrow">{copy.billReceiptTitle}</p>
      <h1 className="success-screen__number">{copy.tableService.heading(tableCode)}</h1>
      <p className="success-screen__lead">{[storeName, when].filter(Boolean).join(" \u00b7 ")}</p>
      <section className="success-card" aria-label={copy.yourItems}>
        {bill.rounds.flatMap((round) => [
          <div key={`${round.id}-head`}><strong>{copy.tableService.round(round.label, clock(round.placedAt))}</strong></div>,
          <ul key={round.id} className="success-card__items">
            {round.items.map((item, index) => (
              <li key={index}><span>{item.qty}× {item.name}{item.options.length ? <small>{item.options.join(", ")}</small> : null}</span><span>{formatIdr(item.lineTotal)}</span></li>
            ))}
          </ul>,
        ])}
        <OrderBill order={total} copy={copy} totalLabel={copy.tableService.total} />
        {payments.map((payment, index) => (
          <div key={index}><span>{copy.billReceiptPaidWith(payment.method)}</span><strong>{formatIdr(payment.amount)}</strong></div>
        ))}
      </section>
      <p className="success-screen__lead">{copy.receiptSentTo(onOneLine(phoneMasked))}</p>
      <button className="primary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/menu`)}>
        {copy.browseMenu} <ChevronRight size={19} aria-hidden="true" />
      </button>
    </main>
  );
}
