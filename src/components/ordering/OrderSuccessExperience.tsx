"use client";

import { CheckCircle2, ChevronRight, ReceiptText } from "lucide-react";
import { formatIdr } from "@/lib/ordering/cart";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

const channelLabels = {
  QRIS: "QRIS demo",
  GOPAY: "GoPay demo",
  SHOPEEPAY: "ShopeePay demo",
  DANA: "DANA demo",
  OVO: "OVO demo",
  VIRTUAL_ACCOUNT: "Virtual account demo",
};

export function OrderSuccessExperience() {
  const { demoOrder, clearDemoOrder, tenant } = useOrder();
  const router = useMotionRouter();

  if (!demoOrder) {
    return (
      <main className="success-screen success-screen--empty">
        <ReceiptText size={36} aria-hidden="true" />
        <h1>No demo payment to show</h1>
        <p>Start an order to walk through the payment demonstration.</p>
        <button className="primary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/menu`)}>Browse menu</button>
      </main>
    );
  }

  return (
    <main className="success-screen">
      <span className="success-screen__seal" aria-hidden="true"><CheckCircle2 size={46} /></span>
      <p className="eyebrow">Demo complete</p>
      <h1>Demo payment verified</h1>
      <p className="success-screen__lead">No payment was sent. This is the completion state for the ordering walkthrough.</p>
      <section className="success-card" aria-label="Demo order details">
        <div><span>Order reference</span><strong>{demoOrder.id}</strong></div>
        <div><span>Demo method</span><strong>{channelLabels[demoOrder.paymentChannel]}</strong></div>
        <div><span>Amount</span><strong>{formatIdr(demoOrder.amountRupiah)}</strong></div>
      </section>
      <button className="primary-button" type="button" onClick={() => { clearDemoOrder(); router.push(`/order/${tenant.slug}/menu`); }}>
        Start a new order <ChevronRight size={19} aria-hidden="true" />
      </button>
    </main>
  );
}
