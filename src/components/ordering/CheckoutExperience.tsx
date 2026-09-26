"use client";

import { ArrowLeft, Building2, CheckCircle2, Copy, QrCode, ShoppingBag, Smartphone, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatIdr, getCartLineTotal, getCartTotal } from "@/lib/ordering/cart";
import { DEMO_VIRTUAL_ACCOUNT_NUMBER } from "@/lib/ordering/demo-payment";
import { track } from "@/lib/telemetry/browser";
import type { PaymentChannel } from "@/types/ordering";
import { LanguageToggle } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

const channelIcons: Record<PaymentChannel, typeof QrCode> = {
  QRIS: QrCode,
  GOPAY: Smartphone,
  SHOPEEPAY: Smartphone,
  DANA: Smartphone,
  OVO: Smartphone,
  VIRTUAL_ACCOUNT: Building2,
};

const qrCells = [
  1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1,
  1, 1, 0, 1, 0, 1, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 0, 1, 1, 1,
  1, 0, 1, 0, 1, 0, 0, 1, 1, 0, 1, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0,
  1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1,
];

function DemoPaymentSheet({ channel, total, onClose }: { channel: PaymentChannel; total: number; onClose: () => void }) {
  const { completeDemoPayment, showToast, tenant, copy } = useOrder();
  const router = useMotionRouter();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [checking, setChecking] = useState(false);
  const Icon = channelIcons[channel];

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
      showToast(copy.demoVerified);
      router.push(`/order/${tenant.slug}/success`);
    }, 900);
  }

  const isVa = channel === "VIRTUAL_ACCOUNT";
  const isQris = channel === "QRIS";

  return (
    <div className="sheet-backdrop" onMouseDown={(event) => !checking && event.target === event.currentTarget && onClose()}>
      <section className="payment-sheet payment-sheet--demo" role="dialog" aria-modal="true" aria-labelledby="payment-demo-heading">
        <button ref={closeButtonRef} className="icon-button payment-sheet__close" type="button" onClick={onClose} disabled={checking} aria-label={copy.closePaymentDemo}><X size={21} aria-hidden="true" /></button>
        <span className="payment-sheet__icon" aria-hidden="true"><Icon size={31} /></span>
        <p className="eyebrow">{copy.demoPayment}</p>
        <h2 id="payment-demo-heading">{copy.channelTitle[channel]}</h2>
        <p className="payment-sheet__amount">{formatIdr(total)}</p>

        {isQris ? <div className="payment-demo payment-demo--qris"><div className="demo-qr" aria-label={copy.demoQrLabel} role="img">{qrCells.map((cell, index) => <span key={index} className={cell ? "demo-qr__cell demo-qr__cell--filled" : "demo-qr__cell"} />)}<span className="demo-qr__badge">DEMO</span></div><p>{copy.demoQrNote}</p></div> : null}
        {isVa ? <div className="payment-demo payment-demo--va"><span>{copy.demoVaLabel}</span><strong>{DEMO_VIRTUAL_ACCOUNT_NUMBER}</strong><button type="button" onClick={() => navigator.clipboard?.writeText(DEMO_VIRTUAL_ACCOUNT_NUMBER)}><Copy size={16} aria-hidden="true" /> {copy.copyNumber}</button><p>{copy.demoVaNote}</p></div> : null}
        {!isQris && !isVa ? <div className="payment-demo"><CheckCircle2 size={29} aria-hidden="true" /><p>{copy.demoWalletNote}</p></div> : null}

        <p className="payment-sheet__disclaimer">{copy.demoLiveNote}</p>
        <button className="primary-button" type="button" onClick={verifyDemoPayment} disabled={checking}>{checking ? copy.checkingDemo : isVa ? copy.checkDemo : copy.simulatePaid}</button>
      </section>
    </div>
  );
}

export function CheckoutExperience() {
  const router = useMotionRouter();
  const { tenant, cart, copy } = useOrder();
  const [selectedChannel, setSelectedChannel] = useState<PaymentChannel>(tenant.paymentChannels[0]);
  const [showPaymentDemo, setShowPaymentDemo] = useState(false);
  const total = getCartTotal(cart.lines);
  const menuHref = `/order/${tenant.slug}/menu`;

  // Opened with nothing in the cart (a reload, or a shared link): point back to the menu instead of
  // offering a Rp0 payment.
  if (!cart.lines.length) {
    return (
      <div className="checkout-screen">
        <header className="page-header"><button className="icon-button icon-button--plain" type="button" onClick={() => router.push(menuHref)} aria-label={copy.back}><ArrowLeft size={22} aria-hidden="true" /></button><h1>{copy.checkoutTitle}</h1><LanguageToggle /></header>
        <section className="checkout-section">
          <div className="empty-state empty-state--checkout">
            <ShoppingBag size={27} aria-hidden="true" />
            <h2>{copy.emptyCartTitle}</h2>
            <p>{copy.emptyCartBody}</p>
            <button className="secondary-button" type="button" onClick={() => router.push(menuHref)}>{copy.browseMenu}</button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="checkout-screen">
      <header className="page-header"><button className="icon-button icon-button--plain" type="button" onClick={() => router.back()} aria-label={copy.back}><ArrowLeft size={22} aria-hidden="true" /></button><h1>{copy.checkoutTitle}</h1><LanguageToggle /></header>
      <section className="checkout-section" aria-labelledby="order-summary-heading">
        <div className="checkout-section__heading"><p className="eyebrow">{copy.orderSummary}</p><h2 id="order-summary-heading">{copy.checkItems}</h2></div>
        <div className="checkout-items">{cart.lines.map((line) => <div className="checkout-item" key={line.id}><span>{line.quantity}×</span><div><strong>{line.menuItemName}</strong>{line.selectedModifierOptions.length ? <small>{line.selectedModifierOptions.map((option) => option.modifierOptionName).join(", ")}</small> : null}</div><strong>{formatIdr(getCartLineTotal(line))}</strong></div>)}</div>
        <div className="checkout-total"><span>{copy.total}</span><strong>{formatIdr(total)}</strong></div>
        <p className="checkout-caption">{copy.priceRecheck}</p>
      </section>
      <section className="checkout-section" aria-labelledby="payment-method-heading">
        <div className="checkout-section__heading"><p className="eyebrow">{copy.payment}</p><h2 id="payment-method-heading">{copy.chooseDemoMethod}</h2><p>{copy.demoMethodsNote}</p></div>
        <div className="payment-options">{tenant.paymentChannels.map((channel) => { const PaymentIcon = channelIcons[channel]; return <label className="payment-option" key={channel}><span className="payment-option__icon" aria-hidden="true"><PaymentIcon size={21} /></span><span><strong>{copy.channelTitle[channel]}</strong><small>{copy.channelSubtitle[channel]}</small></span><input type="radio" name="payment-channel" checked={selectedChannel === channel} onChange={() => { track("order.payment_channel_selected", { channel }); setSelectedChannel(channel); }} /></label>; })}</div>
      </section>
      <div className="payment-dock"><div><span>{copy.total}</span><strong>{formatIdr(total)}</strong></div><button className="primary-button" type="button" onClick={() => { track("order.payment_opened", { channel: selectedChannel, total_rupiah: total, demo: true }); setShowPaymentDemo(true); }}>{copy.openPaymentDemo}</button><p>{copy.demoOnly}</p></div>
      {showPaymentDemo ? <DemoPaymentSheet channel={selectedChannel} total={total} onClose={() => { track("order.payment_cancelled", { channel: selectedChannel }); setShowPaymentDemo(false); }} /> : null}
    </div>
  );
}
