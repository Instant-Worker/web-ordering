"use client";

import { AlertCircle, Banknote, Building2, QrCode, Smartphone, type LucideIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { methodRows, orderErrorAction, type MethodKind, type OrderErrorAction } from "@/lib/ordering/checkout-v2";
import type { PaymentChannel } from "@/types/ordering";
import { useOrder } from "./OrderProvider";

const kindIcons: Record<MethodKind, LucideIcon> = { cashac: Banknote, qris: QrCode, va: Building2, wallet: Smartphone };

/**
 * The payment picker of the v2 checkout (PAY-10c): one card per way to pay, in the order Studio set, with an icon in the
 * store's brand colour, a name and one line. A way to pay the store does not offer is not drawn. Choosing only sets the
 * channel the checkout already sends; nothing here opens or confirms a payment, and no gateway name or fee appears.
 */
export function PaymentMethodsV2({ channels, selected, onSelect, labelledBy }: { channels: readonly PaymentChannel[]; selected: PaymentChannel | undefined; onSelect: (channel: PaymentChannel) => void; labelledBy: string }) {
  const { copy } = useOrder();
  const guide = copy.checkoutV2.howToPay;
  return (
    <div className="pay-v2" role="group" aria-labelledby={labelledBy}>
      {methodRows(channels).map(({ channel, kind }) => {
        const Icon = kindIcons[kind];
        return (
          <div className="pay-v2__item" key={channel}>
            <label className="pay-v2__row">
              <span className="pay-v2__icon" aria-hidden="true"><Icon size={20} /></span>
              <span className="pay-v2__text"><strong>{copy.channelTitle[channel]}</strong><small>{copy.onlineChannelSubtitle[channel]}</small></span>
              <input type="radio" name="payment-channel" checked={selected === channel} onChange={() => onSelect(channel)} />
            </label>
            <details className="pay-v2__guide">
              <summary>{guide.summary}</summary>
              <ol>{guide.steps[channel].map((step) => <li key={step}>{step}</li>)}</ol>
            </details>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The order error of the v2 checkout: what went wrong in the guest's words, and the one next step that fits it. It takes
 * focus when it appears, so a screen reader and a keyboard land on it instead of searching for it.
 */
export function OrderErrorV2({ code, message, onRetry, onCart, onMenu }: { code: string; message: string; onRetry: () => void; onCart: () => void; onMenu: () => void }) {
  const { copy } = useOrder();
  const words = copy.checkoutV2;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), [code, message]);
  const action: OrderErrorAction = orderErrorAction(code);
  const next = { cart: [words.errorCart, onCart], retry: [words.errorRetry, onRetry], menu: [words.errorMenu, onMenu] } as const;
  const step = action === "none" ? null : next[action];
  return (
    <div className="order-error-v2" ref={ref} tabIndex={-1} role="alert" data-action={action}>
      <span className="order-error-v2__icon" aria-hidden="true"><AlertCircle size={22} /></span>
      <div>
        <h2>{words.errorTitle}</h2>
        <p>{message}</p>
      </div>
      {step ? <button className="secondary-button" type="button" onClick={step[1]}>{step[0]}</button> : null}
    </div>
  );
}
