"use client";

import { AlertCircle, Banknote, Check, Building2, CreditCard, QrCode, Smartphone, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PAY_BANK_NAMES } from "@/lib/payments/pay-methods";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";
import { methodRows, orderErrorAction, shownChannels, type MethodKind, type OrderErrorAction } from "@/lib/ordering/checkout-v2";
import type { PaymentChannel } from "@/types/ordering";
import { useOrder } from "./OrderProvider";

const kindIcons: Record<MethodKind, LucideIcon> = { cashac: Banknote, qris: QrCode, va: Building2, wallet: Smartphone, card: CreditCard };

/**
 * The payment picker of the v2 checkout (PAY-10c): one card per way to pay, in the order Studio set, with an icon in the
 * store's brand colour, a name and one line. A way to pay the store does not offer is not drawn. Choosing only sets the
 * channel the checkout already sends; nothing here opens or confirms a payment, and no gateway name or fee appears.
 */
const bankName = (code: string) => (PAY_BANK_NAMES as Record<string, string>)[code] ?? code.toUpperCase();

/** The banks of a virtual account in a bottom sheet: one row per bank, the chosen one ticked. Tapping a bank picks it and closes the sheet. */
function BankSheet({ banks, bank, onPick, onClose }: { banks: readonly string[]; bank: string | undefined; onPick: (bank: string) => void; onClose: () => void }) {
  const { copy } = useOrder();
  const words = copy.checkoutV2.bankSheet;
  const [draft, setDraft] = useState(bank ?? banks[0]);
  // Portaled to the canvas, not drawn in place: inside the form it sits in a stacking context under the bottom bar (z-index 35).
  return (
    <Dialog onClose={onClose} scrimClassName="sheet-backdrop" className="bank-sheet" container={document.querySelector<HTMLElement>(".tenant-canvas")}>
      <DialogTitle asChild><h2>{words.title}</h2></DialogTitle>
      <p className="bank-sheet__hint">{words.hint}</p>
      <ul className="bank-sheet__list">
        {banks.map((code) => (
          <li key={code}>
            <button type="button" className="bank-sheet__row" aria-pressed={code === draft} onClick={() => setDraft(code)}>
              <span className="bank-sheet__badge" aria-hidden="true">{bankName(code).slice(0, 3)}</span>
              <span>{bankName(code)}</span>
              {code === draft ? <Check size={18} aria-hidden="true" /> : null}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="primary-button bank-sheet__confirm" onClick={() => { onPick(draft); onClose(); }}>{words.use(bankName(draft))}</button>
    </Dialog>
  );
}

export function PaymentMethodsV2({ channels, selected, onSelect, labelledBy, banks = [], bank, onBank }: { channels: readonly PaymentChannel[]; selected: PaymentChannel | undefined; onSelect: (channel: PaymentChannel) => void; labelledBy: string; banks?: readonly string[]; bank?: string; onBank?: (bank: string) => void }) {
  const { copy } = useOrder();
  const [sheet, setSheet] = useState(false);
  // "Bayar sekarang" comes first, "Nanti di kasir" after it; each keeps the order Studio set.
  const rows = methodRows(shownChannels(channels));
  // "Bayar sekarang" and "Nanti di toko" only mean something when the store offers both kinds.
  const grouped = rows.some((r) => r.kind === "cashac") && rows.some((r) => r.kind !== "cashac");
  const title = (channel: PaymentChannel) => (channel === "VIRTUAL_ACCOUNT" && banks.length === 1 ? `${copy.channelTitle[channel]} ${bankName(banks[0])}` : copy.channelTitle[channel]);
  const bankButton = (
    <button type="button" className="pay-v2__bank" onClick={() => setSheet(true)}>
      <span>{copy.checkoutV2.bankSheet.row}: <strong>{bank ? bankName(bank) : ""}</strong></span>
      <span aria-hidden="true">{copy.checkoutV2.bankSheet.change} ›</span>
    </button>
  );
  const sheetNode = sheet && bank && onBank ? <BankSheet banks={banks} bank={bank} onPick={onBank} onClose={() => setSheet(false)} /> : null;
  // One way to pay is not a choice: say it in a sentence, already selected (the checkout sends the first shown channel).
  // A virtual account with several banks keeps its bank button, so the guest still sees and changes where to transfer.
  if (rows.length === 1) {
    const { channel, kind } = rows[0];
    return (
      <>
        <p className="pay-v2__only" data-channel={channel}>{kind === "cashac" ? title(channel) : copy.checkoutV2.payOnly(title(channel))}</p>
        {channel === "VIRTUAL_ACCOUNT" && bank && banks.length > 1 ? bankButton : null}
        {sheetNode}
      </>
    );
  }
  return (
    <div className="pay-v2" role="group" aria-labelledby={labelledBy}>
      {rows.map(({ channel, kind }, index) => {
        const Icon = kindIcons[kind];
        const group = kind === "cashac" ? "later" : "now";
        const heading = grouped && (index === 0 || (rows[index - 1].kind === "cashac" ? "later" : "now") !== group);
        return (
          <div className="pay-v2__item" key={channel}>
            {heading ? <h3 className="pay-v2__group">{copy.checkoutV2.payGroups[group]}</h3> : null}
            <label className="pay-v2__row">
              <span className="pay-v2__icon" aria-hidden="true"><Icon size={20} /></span>
              <span className="pay-v2__text"><strong>{title(channel)}</strong><small>{copy.onlineChannelSubtitle[channel]}</small></span>
              <input type="radio" name="payment-channel" checked={selected === channel} onChange={() => onSelect(channel)} />
            </label>
            {channel === "VIRTUAL_ACCOUNT" && selected === channel && bank && banks.length > 1 ? bankButton : null}
          </div>
        );
      })}
      {sheetNode}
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
