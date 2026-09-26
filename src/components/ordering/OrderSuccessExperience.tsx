"use client";

import { CheckCircle2, ChevronRight, ReceiptText } from "lucide-react";
import { useEffect } from "react";
import { formatIdr } from "@/lib/ordering/cart";
import { track } from "@/lib/telemetry/browser";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

export function OrderSuccessExperience() {
  const { demoOrder, clearDemoOrder, tenant, copy } = useOrder();
  const router = useMotionRouter();
  const orderId = demoOrder?.id ?? null;
  useEffect(() => {
    track("order.success_viewed", { channel: demoOrder?.paymentChannel ?? null, total_rupiah: demoOrder?.amountRupiah ?? null });
    // Once per order shown, not on every re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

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
