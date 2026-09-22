"use client";

import { ArrowLeft, Building2, CheckCircle2, Copy, QrCode, Smartphone, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatIdr, getCartLineTotal, getCartTotal } from "@/lib/ordering/cart";
import { DEMO_VIRTUAL_ACCOUNT_NUMBER } from "@/lib/ordering/demo-payment";
import type { PaymentChannel } from "@/types/ordering";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

const channelContent: Record<PaymentChannel, { title: string; subtitle: string; icon: typeof QrCode }> = {
  QRIS: { title: "QRIS", subtitle: "Show a demo QR verification", icon: QrCode },
  GOPAY: { title: "GoPay", subtitle: "Show a demo payment check", icon: Smartphone },
  SHOPEEPAY: { title: "ShopeePay", subtitle: "Show a demo payment check", icon: Smartphone },
  DANA: { title: "DANA", subtitle: "Show a demo payment check", icon: Smartphone },
  OVO: { title: "OVO", subtitle: "Show a demo payment check", icon: Smartphone },
  VIRTUAL_ACCOUNT: { title: "Virtual account", subtitle: "Show a demo VA number", icon: Building2 },
};

const qrCells = [
  1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1,
  1, 1, 0, 1, 0, 1, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 0, 1, 1, 1,
  1, 0, 1, 0, 1, 0, 0, 1, 1, 0, 1, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0,
  1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1,
];

function DemoPaymentSheet({ channel, total, onClose }: { channel: PaymentChannel; total: number; onClose: () => void }) {
  const { completeDemoPayment, showToast, tenant } = useOrder();
  const router = useMotionRouter();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [checking, setChecking] = useState(false);
  const content = channelContent[channel];
  const Icon = content.icon;

  useEffect(() => {
    closeButtonRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && !checking && onClose();
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [checking, onClose]);

  function verifyDemoPayment() {
    setChecking(true);
    window.setTimeout(() => {
      const order = completeDemoPayment(channel);
      if (!order) {
        setChecking(false);
        onClose();
        return;
      }
      showToast("Demo payment verified");
      router.push(`/order/${tenant.slug}/success`);
    }, 900);
  }

  const isVa = channel === "VIRTUAL_ACCOUNT";
  const isQris = channel === "QRIS";

  return (
    <div className="sheet-backdrop" onMouseDown={(event) => !checking && event.target === event.currentTarget && onClose()}>
      <section className="payment-sheet payment-sheet--demo" role="dialog" aria-modal="true" aria-labelledby="payment-demo-heading">
        <button ref={closeButtonRef} className="icon-button payment-sheet__close" type="button" onClick={onClose} disabled={checking} aria-label="Close payment demo"><X size={21} aria-hidden="true" /></button>
        <span className="payment-sheet__icon" aria-hidden="true"><Icon size={31} /></span>
        <p className="eyebrow">Demo payment</p>
        <h2 id="payment-demo-heading">{content.title}</h2>
        <p className="payment-sheet__amount">{formatIdr(total)}</p>

        {isQris ? <div className="payment-demo payment-demo--qris"><div className="demo-qr" aria-label="Demo QR code. Not scannable." role="img">{qrCells.map((cell, index) => <span key={index} className={cell ? "demo-qr__cell demo-qr__cell--filled" : "demo-qr__cell"} />)}<span className="demo-qr__badge">DEMO</span></div><p>This is a decorative demo QR. It cannot receive a payment.</p></div> : null}
        {isVa ? <div className="payment-demo payment-demo--va"><span>Demo virtual-account number</span><strong>{DEMO_VIRTUAL_ACCOUNT_NUMBER}</strong><button type="button" onClick={() => navigator.clipboard?.writeText(DEMO_VIRTUAL_ACCOUNT_NUMBER)}><Copy size={16} aria-hidden="true" /> Copy number</button><p>This number is for the demo only and cannot accept a transfer.</p></div> : null}
        {!isQris && !isVa ? <div className="payment-demo"><CheckCircle2 size={29} aria-hidden="true" /><p>This demo models a provider confirmation. It does not open or charge a wallet.</p></div> : null}

        <p className="payment-sheet__disclaimer">A live build must verify the Midtrans server notification or status check before marking an order paid.</p>
        <button className="primary-button" type="button" onClick={verifyDemoPayment} disabled={checking}>{checking ? "Checking demo payment…" : isVa ? "Check demo payment" : "Simulate payment received"}</button>
      </section>
    </div>
  );
}

export function CheckoutExperience() {
  const router = useMotionRouter();
  const { tenant, cart } = useOrder();
  const [selectedChannel, setSelectedChannel] = useState<PaymentChannel>(tenant.paymentChannels[0]);
  const [showPaymentDemo, setShowPaymentDemo] = useState(false);
  const total = getCartTotal(cart.lines);

  return (
    <div className="checkout-screen">
      <header className="page-header"><button className="icon-button icon-button--plain" type="button" onClick={() => router.back()} aria-label="Back to cart"><ArrowLeft size={22} aria-hidden="true" /></button><h1>Review payment</h1><span className="page-header__spacer" /></header>
      <section className="checkout-section" aria-labelledby="order-summary-heading">
        <div className="checkout-section__heading"><p className="eyebrow">Order summary</p><h2 id="order-summary-heading">Check your items</h2></div>
        <div className="checkout-items">{cart.lines.map((line) => <div className="checkout-item" key={line.id}><span>{line.quantity}×</span><div><strong>{line.menuItemName}</strong>{line.selectedModifierOptions.length ? <small>{line.selectedModifierOptions.map((option) => option.modifierOptionName).join(", ")}</small> : null}</div><strong>{formatIdr(getCartLineTotal(line))}</strong></div>)}</div>
        <div className="checkout-total"><span>Total</span><strong>{formatIdr(total)}</strong></div>
        <p className="checkout-caption">The POS must recheck price, availability, and order details before a production payment intent is created.</p>
      </section>
      <section className="checkout-section" aria-labelledby="payment-method-heading">
        <div className="checkout-section__heading"><p className="eyebrow">Payment</p><h2 id="payment-method-heading">Choose a demo method</h2><p>QRIS and virtual account include their own demonstration screens.</p></div>
        <div className="payment-options">{tenant.paymentChannels.map((channel) => { const item = channelContent[channel]; const PaymentIcon = item.icon; return <label className="payment-option" key={channel}><span className="payment-option__icon" aria-hidden="true"><PaymentIcon size={21} /></span><span><strong>{item.title}</strong><small>{item.subtitle}</small></span><input type="radio" name="payment-channel" checked={selectedChannel === channel} onChange={() => setSelectedChannel(channel)} /></label>; })}</div>
      </section>
      <div className="payment-dock"><div><span>Total</span><strong>{formatIdr(total)}</strong></div><button className="primary-button" type="button" disabled={!cart.lines.length} onClick={() => setShowPaymentDemo(true)}>Open payment demo</button><p>Demo only. No payment is created.</p></div>
      {showPaymentDemo ? <DemoPaymentSheet channel={selectedChannel} total={total} onClose={() => setShowPaymentDemo(false)} /> : null}
    </div>
  );
}
