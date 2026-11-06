"use client";

import { AlertCircle, Building2, CreditCard, Nfc, QrCode, Smartphone, type LucideIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { methodGroups, orderErrorAction, type MethodKind, type OrderErrorAction } from "@/lib/ordering/checkout-v2";
import type { PaymentChannel } from "@/types/ordering";
import { useOrder } from "./OrderProvider";

const groupIcons: Record<MethodKind, LucideIcon> = { tap: Nfc, qris: QrCode, va: Building2, wallet: Smartphone, card: CreditCard };

/**
 * The payment picker of the v2 checkout (ORD2-14): cashier, QRIS, virtual account, wallets and card as groups. A group the
 * merchant has not turned on is drawn switched off with the reason, so the guest sees what exists and why it cannot be
 * chosen. Choosing only sets the channel the checkout already sends; nothing here opens or confirms a payment.
 */
export function PaymentMethodsV2({ channels, selected, onSelect, labelledBy }: { channels: readonly PaymentChannel[]; selected: PaymentChannel | undefined; onSelect: (channel: PaymentChannel) => void; labelledBy: string }) {
  const { copy } = useOrder();
  const words = copy.checkoutV2;
  return (
    <div className="pay-v2" role="radiogroup" aria-labelledby={labelledBy}>
      {methodGroups(channels).map((group) => {
        const GroupIcon = groupIcons[group.kind];
        // What a switched-off group calls itself. A wallet group is only drawn with a channel on; if it ever came empty it would read by its group name.
        const offWords: Partial<Record<MethodKind, [string, string]>> = {
          tap: [words.tapTitle, words.tapHint],
          qris: [copy.channelTitle.QRIS, copy.onlineChannelSubtitle.QRIS],
          va: [copy.channelTitle.VIRTUAL_ACCOUNT, copy.onlineChannelSubtitle.VIRTUAL_ACCOUNT],
          card: [words.cardTitle, words.cardHint],
        };
        const off = offWords[group.kind] ?? [words.methodGroups[group.kind], ""];
        return (
          <div className="pay-v2__group" role="group" aria-label={words.methodGroups[group.kind]} key={group.kind}>
            <p className="pay-v2__group-name" aria-hidden="true">{words.methodGroups[group.kind]}</p>
            {group.channels.length ? (
              group.channels.map((channel) => (
                <label className="pay-v2__row" key={channel}>
                  <span className="pay-v2__icon" aria-hidden="true"><GroupIcon size={20} /></span>
                  <span className="pay-v2__text"><strong>{copy.channelTitle[channel]}</strong><small>{copy.onlineChannelSubtitle[channel]}</small></span>
                  <input type="radio" name="payment-channel" checked={selected === channel} onChange={() => onSelect(channel)} />
                </label>
              ))
            ) : (
              <label className="pay-v2__row" data-off="true">
                <span className="pay-v2__icon" aria-hidden="true"><GroupIcon size={20} /></span>
                <span className="pay-v2__text">
                  <strong>{off[0]}</strong>
                  <small>{off[1]}</small>
                  <small className="pay-v2__why" id={`pay-v2-off-${group.kind}`}>{words.methodOff}</small>
                </span>
                <input type="radio" name="payment-channel" disabled aria-describedby={`pay-v2-off-${group.kind}`} />
              </label>
            )}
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
