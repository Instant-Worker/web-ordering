"use client";

import { AlertCircle, ArrowLeft, ChevronRight, Banknote, Building2, CalendarClock, CheckCircle2, Clock, Copy, CreditCard, QrCode, ShoppingBag, Smartphone, Ticket, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ServingLoader, ServingSpinner } from "@/components/motion/ServingLoader";
import { normalizePhone } from "@/lib/contact";
import { amountInRange, formatIdr, limitItems, getCartQuantity, getCartTotal } from "@/lib/ordering/cart";
import { checkoutButtonText, checkoutMode, paymentAsked } from "@/lib/ordering/checkout-mode";
import { readRememberedChannel, rememberChannel, shownChannels, startingChannel } from "@/lib/ordering/checkout-v2";
import { checkoutLineTotals, type QuotedLines } from "@/lib/ordering/checkout-lines";
import type { Locale, OrderingCopy, VoucherRefusalCode } from "@/lib/ordering/copy";
import { DEMO_VIRTUAL_ACCOUNT_NUMBER } from "@/lib/ordering/demo-payment";
import { cartSignature, requestQuote, type OrderFailure } from "@/lib/ordering/guest-order";
import { clearRememberedContact, loadRememberedContact, saveRememberedContact } from "@/lib/ordering/guest-contact-memory";
import { memberReady } from "@/lib/ordering/loyalty";
import { dayChipName, groupSlotsByDay, shortDate, storeToday } from "@/lib/ordering/pickup";
import { orderBill, quoteBillInput } from "@/lib/ordering/order-bill";
import { openPayment } from "@/lib/ordering/snap";
import { track } from "@/lib/telemetry/browser";
import type { OrderQuote, PaymentChannel, PickupSlot } from "@/types/ordering";
import { AnimatedRupiah } from "./motion";
import { OrderItems } from "./OrderItems";
import { PendingPayNotice } from "./PendingPayNotice";
import { OrderErrorV2, PaymentMethodsV2 } from "./CheckoutV2";
import { PAYMENT_FAILURE_CODES } from "@/lib/ordering/checkout-v2";
import { LanguageToggle, PaymentIntro, StoreNotice } from "./OrderControls";
import { OrderFormFields, formErrors, type FormErrors } from "./OrderFormFields";
import { checkBuzzer } from "@/lib/ordering/buzzer";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

const noSubscribe = () => () => undefined;
const channelIcons: Record<PaymentChannel, typeof QrCode> = {
  QRIS: QrCode,
  GOPAY: Smartphone,
  SHOPEEPAY: Smartphone,
  DANA: Smartphone,
  OVO: Smartphone,
  VIRTUAL_ACCOUNT: Building2,
  CARD: CreditCard,
  CASHAC: Banknote,
};

const qrCells = [
  1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1,
  1, 1, 0, 1, 0, 1, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 0, 1, 1, 1,
  1, 0, 1, 0, 1, 0, 0, 1, 1, 0, 1, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0,
  1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1,
];

/** The demo payment sheet, on the shared Radix Dialog (ADR-118): Tab trapped, Esc closes, focus given back. Exported for the DOM test. */
export function DemoPaymentSheet({ channel, total, onClose }: { channel: PaymentChannel; total: number; onClose: () => void }) {
  const { completeDemoPayment, showToast, tenant, copy } = useOrder();
  const router = useMotionRouter();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [checking, setChecking] = useState(false);
  const Icon = channelIcons[channel];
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
    // Esc and a tap on the backdrop close it, except while the payment is being checked.
    <Dialog onClose={() => !checking && onClose()} initialFocus={closeButtonRef} scrimClassName="sheet-backdrop" className="payment-sheet payment-sheet--demo">
        <button ref={closeButtonRef} className="icon-button payment-sheet__close" type="button" onClick={onClose} disabled={checking} aria-label={copy.closePaymentDemo}><X size={21} aria-hidden="true" /></button>
        <span className="payment-sheet__icon" aria-hidden="true"><Icon size={31} /></span>
        <p className="eyebrow">{copy.demoPayment}</p>
        <DialogTitle asChild>
          <h2>{copy.channelTitle[channel]}</h2>
        </DialogTitle>
        <p className="payment-sheet__amount">{formatIdr(total)}</p>

        {isQris ? <div className="payment-demo payment-demo--qris"><div className="demo-qr" aria-label={copy.demoQrLabel} role="img">{qrCells.map((cell, index) => <span key={index} className={cell ? "demo-qr__cell demo-qr__cell--filled" : "demo-qr__cell"} />)}<span className="demo-qr__badge">DEMO</span></div><p>{copy.demoQrNote}</p></div> : null}
        {isVa ? <div className="payment-demo payment-demo--va"><span>{copy.demoVaLabel}</span><strong>{DEMO_VIRTUAL_ACCOUNT_NUMBER}</strong><button type="button" onClick={() => navigator.clipboard?.writeText(DEMO_VIRTUAL_ACCOUNT_NUMBER)}><Copy size={16} aria-hidden="true" /> {copy.copyNumber}</button><p>{copy.demoVaNote}</p></div> : null}
        {!isQris && !isVa ? <div className="payment-demo"><CheckCircle2 size={29} aria-hidden="true" /><p>{copy.demoWalletNote}</p></div> : null}

        <p className="payment-sheet__disclaimer">{copy.demoLiveNote}</p>
        <button className="primary-button" type="button" onClick={verifyDemoPayment} disabled={checking}>{checking ? copy.checkingDemo : isVa ? copy.checkDemo : copy.simulatePaid}</button>
    </Dialog>
  );
}

/**
 * "Sekarang" or "Jadwalkan" for a takeaway order at a store that takes scheduled pickups (ADR-043).
 * Only the server's slots are offered, grouped by the store's own dates; the server checks the one
 * sent back again when the order is placed.
 */
export function PickupPicker({
  preorder,
  mode,
  onMode,
  day,
  onDay,
  slotAt,
  onSlot,
  refused,
}: {
  preorder: { timeZone: string; slots: PickupSlot[] };
  mode: "now" | "later";
  onMode: (mode: "now" | "later") => void;
  day: string | null;
  onDay: (date: string) => void;
  slotAt: string | null;
  onSlot: (at: string) => void;
  /** The server just refused the slot the guest had picked; say so here, where the next one is picked. */
  refused: boolean;
}) {
  const { copy, locale } = useOrder();
  const days = groupSlotsByDay(preorder.slots);
  const shown = days.find((d) => d.date === day) ?? days[0];
  const today = storeToday(preorder.timeZone);
  return (
    <section className="checkout-section" aria-labelledby="pickup-heading">
      <div className="checkout-section__heading"><p className="eyebrow">{copy.pickup.eyebrow}</p><h2 id="pickup-heading">{copy.pickup.heading}</h2></div>
      <div className="payment-options pickup-modes" role="radiogroup" aria-labelledby="pickup-heading">
        <label className="payment-option">
          <span className="payment-option__icon" aria-hidden="true"><Clock size={21} /></span>
          <span><strong>{copy.pickup.now}</strong><small>{copy.pickup.nowHint}</small></span>
          <input type="radio" name="pickup-mode" checked={mode === "now"} onChange={() => onMode("now")} />
        </label>
        <label className="payment-option">
          <span className="payment-option__icon" aria-hidden="true"><CalendarClock size={21} /></span>
          <span><strong>{copy.pickup.later}</strong><small>{copy.pickup.laterHint}</small></span>
          <input type="radio" name="pickup-mode" checked={mode === "later"} onChange={() => onMode("later")} />
        </label>
      </div>
      {mode === "later" ? (
        shown ? (
          <div className="pickup-picker">
            <fieldset className="pickup-days">
              <legend>{copy.pickup.dayLabel}</legend>
              <div className="pickup-days__row">
                {days.map((d) => (
                  <label className="pickup-chip pickup-chip--day" key={d.date}>
                    <input type="radio" name="pickup-day" checked={shown.date === d.date} onChange={() => onDay(d.date)} />
                    <span><strong>{dayChipName(d.date, today, locale, copy.pickup)}</strong><small>{shortDate(d.date, locale)}</small></span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="pickup-times">
              <legend>{copy.pickup.timeLabel}</legend>
              <div className="pickup-times__grid">
                {shown.slots.map((slot) => (
                  <label className="pickup-chip" key={slot.at}>
                    <input type="radio" name="pickup-time" checked={slotAt === slot.at} onChange={() => onSlot(slot.at)} />
                    <span>{locale === "id" ? slot.time.replace(":", ".") : slot.time}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {/* Live, so a refused slot and the need to pick again are heard as well as seen. */}
            <p id="pickup-caption" className={refused ? "checkout-alert" : "checkout-caption"} role="status" aria-live="polite">
              {refused ? <><AlertCircle size={17} aria-hidden="true" />{copy.orderError.slot_unavailable}</> : slotAt ? copy.pickup.kitchenNote : copy.pickup.choose}
            </p>
          </div>
        ) : (
          <p className="checkout-caption" role="status">{copy.pickup.none}</p>
        )
      ) : null}
    </section>
  );
}

/**
 * Checkout against the server: it prices the cart, then the guest sends it. Orders paid at the counter
 * or on the table's bill go to the kitchen at once; an order paid online first opens the merchant's
 * payment page and the guest lands on its status page, which shows it paid only once the server has
 * verified the payment (ADR-034).
 */
function ServerCheckout({
  payment,
  onLinePrices,
  onPriceChanged,
}: {
  payment: "counter" | "bill" | "online";
  onLinePrices: (lines: QuotedLines | null) => void;
  /** Whether the refused-total notice is up, so the line list does not say the same thing twice (#450 review). */
  onPriceChanged: (shown: boolean) => void;
}) {
  const router = useMotionRouter();
  const { tenant, cart, copy, locale, entry, placeOrder, showToast, orderingBlock, loyalty, voucherCode, setVoucherCode, setLoyaltyOpen } = useOrder();
  // Stamp mode (#405): the phone field says stempel.
  const stampMode = loyalty?.mode === "stamps";
  const serviceMode = cart.serviceMode ?? tenant.serviceModes[0];
  // "Struk dikirim ke WhatsApp …" only where a struk will go: WhatsApp receipts on and not a test order.
  // An order on a table's bill is told about the bill's struk instead: one, to the first number given (#598).
  const receiptHint = Boolean(entry.whatsAppReceipt) && tenant.testMode !== "on";
  const onBill = Boolean(serviceMode && tenant.guestPayment?.[serviceMode] === "bill");
  const signedIn = memberReady(loyalty);
  const [voucherDraft, setVoucherDraft] = useState("");
  const [voucherDraftError, setVoucherDraftError] = useState(false);
  const [quote, setQuote] = useState<OrderQuote | null>(null);
  const [quoteState, setQuoteState] = useState<"loading" | "ready" | "failed">("loading");
  // What the guest is asked to pay: nothing once the server priced the order at Rp0 (#534, #547).
  const asked = paymentAsked(payment, quote);
  const online = asked === "online";
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [phoneError, setPhoneError] = useState(false);
  // Required by the store (#164); the server refuses the order without them too.
  // Not on a mode the server exempts, such as dine in from a table QR at a counter dine-in store (#139).
  // A lookup in the modes the server exempted (`contactExempt` in menu.ts), not the rule itself.
  const modeExempt = Boolean(serviceMode && tenant.contactExemptModes?.includes(serviceMode));
  // Studio can hide either field (ORD2-20); an older page without the flags shows both.
  const nameShown = tenant.contact?.nameShown ?? true;
  const phoneShown = tenant.contact?.phoneShown ?? true;
  const nameRequired = !modeExempt && nameShown && (tenant.contact?.nameRequired ?? false);
  const phoneRequired = !modeExempt && !signedIn && phoneShown && (tenant.contact?.phoneRequired ?? false);
  // Opt-in, off until the guest ticks it; only a field Studio shows is ever kept or filled (ORD2-20, P4).
  const [remember, setRemember] = useState(false);
  const canRemember = nameShown || phoneShown;
  // Storage is only readable after hydration, so the saved values are applied from an effect.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!canRemember) return;
    const saved = loadRememberedContact(tenant.id);
    if (!saved) return;
    setRemember(true);
    if (nameShown && saved.name) setCustomerName((current) => current || saved.name);
    if (phoneShown && saved.phone) setCustomerPhone((current) => current || saved.phone);
  }, [tenant.id, canRemember, nameShown, phoneShown]);
  /* eslint-enable react-hooks/set-state-in-effect */
  function toggleRemember(on: boolean) {
    setRemember(on);
    if (!on) clearRememberedContact(tenant.id);
  }
  const [nameMissing, setNameMissing] = useState(false);
  const [phoneMissing, setPhoneMissing] = useState(false);
  // The phone the quote was priced with: member-only and per-guest promos depend on it.
  const [quotedPhone, setQuotedPhone] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<OrderFailure | null>(null);
  const [priceChanged, setPriceChanged] = useState(false);
  useEffect(() => {
    onPriceChanged(priceChanged);
    return () => onPriceChanged(false);
  }, [onPriceChanged, priceChanged]);
  // The merchant's questions for this service mode (ADR-038); the server checks the answers again.
  const formFields = (serviceMode && tenant.forms?.[serviceMode]) || [];
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [answerErrors, setAnswerErrors] = useState<FormErrors>({});
  const signature = cartSignature(serviceMode ?? null, cart.lines);
  // Channels whose methods accept the server's total (Studio can limit a method to a range).
  const total = quote?.grandTotal ?? getCartTotal(cart.lines);
  const paymentChannels = online
    ? tenant.paymentChannels.filter((channel) => {
        // OVO asks the payer's number, so it is not offered until the guest has given one (or is signed in with theirs).
        if (channel === "OVO" && !signedIn && (!phoneShown || !customerPhone.trim())) return false;
        const ranges = tenant.paymentLimits?.[channel];
        return !ranges || ranges.some((range) => amountInRange(range, total));
      })
    : [];
  // A channel left out only because of the total says so, with the number, so the guest knows what to change (#1513).
  const limitItemsText = online ? limitItems(tenant.paymentChannels, tenant.paymentLimits, total, paymentChannels, (channel) => copy.channelTitle[channel], copy.payLimitItem) : "";
  const limitNote = limitItemsText ? copy.payLimitNote(limitItemsText) : "";
  // The card on top is the one ticked until the guest picks another (shownChannels), so nothing is chosen out of sight.
  // A channel the guest paid with here before comes first when it is still shown; it is read after mount, so the server HTML matches.
  const remembered = useSyncExternalStore(noSubscribe, () => readRememberedChannel(tenant.slug), () => undefined);
  const firstShown = startingChannel(shownChannels(paymentChannels), remembered);
  const [chosenChannel, setChosenChannel] = useState<PaymentChannel | undefined>();
  const selectedChannel = chosenChannel && paymentChannels.includes(chosenChannel) ? chosenChannel : firstShown;
  // The cart and checkout are one page, so the guest "starts checkout" at the first thing done toward paying: picking a way to pay,
  // filling in data, or pressing the button. Opening the page is order.cart_viewed (OrderItems).
  const startedRef = useRef(false);
  const markStarted = () => {
    if (startedRef.current) return;
    startedRef.current = true;
    track("order.checkout_started", { line_count: cart.lines.length, item_count: getCartQuantity(cart.lines), subtotal_rupiah: getCartTotal(cart.lines) });
  };
  const chooseChannel = (channel: PaymentChannel) => {
    markStarted();
    track("order.payment_channel_selected", { channel });
    setChosenChannel(channel);
    rememberChannel(tenant.slug, channel);
  };
  // The bank for a virtual account: the first the store offers until the guest picks another in the sheet.
  const banks = tenant.paymentBanks ?? [];
  const [chosenBank, setChosenBank] = useState<string | undefined>();
  const bank = chosenBank && banks.includes(chosenBank) ? chosenBank : banks[0];
  // A scheduled pickup, offered only for takeaway at a store that takes them; a slot the latest quote no longer has is dropped.
  const preorder = serviceMode === "TAKEAWAY" ? (quote?.preorder ?? null) : null;
  const [pickupMode, setPickupMode] = useState<"now" | "later">("now");
  const [pickupDay, setPickupDay] = useState<string | null>(null);
  const [pickedSlot, setPickedSlot] = useState<string | null>(null);
  const [slotRefused, setSlotRefused] = useState(false);
  const pickSlot = (at: string | null) => {
    setPickedSlot(at);
    setSlotRefused(false);
  };
  const scheduled = Boolean(preorder) && pickupMode === "later";
  const slotAt = scheduled && pickedSlot && preorder!.slots.some((slot) => slot.at === pickedSlot) ? pickedSlot : null;
  // "Nomor buzzer" (ADR-098): not on a table QR, and not for a scheduled pickup, where the server ignores it. It judges the setting again.
  const buzzerRules = !modeExempt && !scheduled ? tenant.buzzer : undefined;
  const [buzzer, setBuzzer] = useState("");
  const [buzzerError, setBuzzerError] = useState<string | null>(null);
  const buzzerProblem = (): string | null => {
    if (!buzzerRules) return null;
    const checked = checkBuzzer(buzzer, buzzerRules.mode, buzzerRules.max);
    if (checked.ok) return null;
    return buzzer.trim() ? copy.buzzerRangeMsg(buzzerRules.max) : copy.buzzerRequiredMsg;
  };

  /** Every quote the page takes, from a quote request or from a refused total, also prices the line list (#389). */
  const applyQuote = (fresh: OrderQuote) => {
    setQuote(fresh);
    onLinePrices(fresh.lineTotals ? { signature, totals: fresh.lineTotals } : null);
  };

  const loadQuote = useCallback(async () => {
    if (!serviceMode) return;
    setQuoteState("loading");
    const result = await requestQuote(tenant.slug, serviceMode, cart.lines, { customerPhone: quotedPhone, voucherCode, storeId: entry.storeId, tableId: entry.table?.id ?? null, modeId: entry.modeId ?? null });
    if (result.ok) {
      applyQuote(result.value);
      setQuoteState("ready");
      setFailure(null);
    } else {
      setQuoteState("failed");
      setFailure(result.error.code === "network" || result.error.code === "other" || result.error.code === "server_error" ? null : result.error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature stands for the cart lines
  }, [tenant.slug, serviceMode, signature, quotedPhone, voucherCode, entry.storeId, entry.table?.id, entry.modeId]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => void loadQuote());
    return () => window.cancelAnimationFrame(frame);
  }, [loadQuote]);

  // Server messages are in Indonesian and name the exact dish; in English the page says it in general terms.
  const failureText = (error: OrderFailure) => {
    if (error.code === "payment_page") return copy.paymentPageFailed;
    if (error.code === "voucher_unavailable" && error.details?.reason === "number_erased") return copy.orderError.voucher_number_erased;
    const specific = ["unavailable", "invalid_choice", "below_minimum", "qty_limit", ...PAYMENT_FAILURE_CODES].includes(error.code) && locale === "id" && error.message;
    const text = specific || copy.orderError[error.code as keyof typeof copy.orderError] || copy.orderError.other;
    // A pause or closed day can carry the merchant's note for guests; it is shown as written.
    const note = (error.code === "paused" || error.code === "closed") && typeof error.details?.message === "string" ? error.details.message : "";
    return note ? `${text} “${note}”` : text;
  };

  function answer(fieldId: string, value: string) {
    setAnswers((current) => ({ ...current, [fieldId]: value }));
    setAnswerErrors((current) => {
      if (!current[fieldId]) return current;
      const next = { ...current };
      delete next[fieldId];
      return next;
    });
  }

  async function submit() {
    if (!quote || sending) return;
    markStarted();
    const missing = formErrors(formFields, answers, copy.formProblem);
    if (Object.keys(missing).length) {
      setAnswerErrors(missing);
      document.getElementById(`order-form-${Object.keys(missing)[0]}`)?.focus();
      return;
    }
    // The same checks the server makes, so a gap or a typo is fixed here instead of coming back as a failed order.
    const noName = nameRequired && !customerName.trim();
    const noPhone = phoneRequired && !customerPhone.trim();
    const noBuzzer = buzzerProblem();
    if (noBuzzer) {
      setBuzzerError(noBuzzer);
      document.getElementById("checkout-buzzer")?.focus();
      return;
    }
    if (noName || noPhone) {
      setNameMissing(noName);
      setPhoneMissing(noPhone);
      document.getElementById(noName ? "customer-name" : "customer-phone")?.focus();
      return;
    }
    if (!signedIn && customerPhone.trim() && !normalizePhone(customerPhone)) {
      setPhoneError(true);
      document.getElementById("customer-phone")?.focus();
      return;
    }
    if (online && !selectedChannel) return;
    if (online && selectedChannel) rememberChannel(tenant.slug, selectedChannel);
    setSending(true);
    setFailure(null);
    if (scheduled && !slotAt) return;
    if (remember && canRemember) {
      // Nothing typed, nothing to keep: an empty save would tick the box next time over an empty form.
      const kept = { name: nameShown ? customerName.trim() : "", phone: phoneShown && !signedIn ? customerPhone.trim() : "" };
      if (kept.name || kept.phone) saveRememberedContact(tenant.id, kept);
    }
    const formAnswers = Object.fromEntries(formFields.map((field) => [field.id, answers[field.id] ?? ""]));
    const result = await placeOrder({
      customerName,
      customerPhone,
      expectedGrandTotal: quote.grandTotal,
      paymentChannel: online ? selectedChannel : undefined,
      paymentMethod: online && selectedChannel === "VIRTUAL_ACCOUNT" && bank ? `va_${bank}` : undefined,
      scheduledFor: slotAt ?? undefined,
      formAnswers,
      buzzerNumber: buzzerRules ? buzzer : undefined,
    });
    if (result.ok && result.value.status === "pending_payment") {
      const order = result.value;
      const statusHref = `/order/${tenant.slug}/status/${order.id}`;
      // Servana Pay has no popup: the status page draws the QR and waits for the server to say it is paid.
      if (!order.payment?.token || !tenant.onlinePayment || tenant.onlinePayment.provider === "servana_pay") {
        router.push(statusHref);
        return;
      }
      track("order.payment_opened", { channel: selectedChannel!, total_rupiah: order.grandTotal, demo: false, payment_id: order.payment.paymentId });
      // Whatever Snap reports (paid, pending, closed), the status page asks the server what happened.
      const opened = await openPayment(tenant.onlinePayment, { token: order.payment.token, redirectUrl: order.payment.redirectUrl }, () => router.push(statusHref));
      if (opened === "failed") {
        setSending(false);
        setFailure({ code: "payment_page", message: "" });
      }
      return;
    }
    if (result.ok) {
      const order = result.value;
      track("order.order_sent", {
        order_id: order.id,
        payment_status: order.paymentStatus,
        item_count: order.items.reduce((sum, item) => sum + item.qty, 0),
        total_rupiah: order.grandTotal,
      });
      showToast(copy.orderReceived);
      // The status page reads the order by its id, so it still shows the order after a reload (#164).
      router.push(`/order/${tenant.slug}/status/${order.id}`);
      return;
    }
    setSending(false);
    track("order.order_failed", { error_code: result.error.code });
    // The server named the question it refused (the form changed since the page loaded, say).
    const refusedField = result.error.code === "invalid_form" ? result.error.details?.fieldId : undefined;
    if (typeof refusedField === "string" && formFields.some((field) => field.id === refusedField)) {
      setAnswerErrors({ [refusedField]: locale === "id" && result.error.message ? result.error.message : copy.orderError.invalid_form });
      document.getElementById(`order-form-${refusedField}`)?.focus();
      return;
    }
    // The number is taken, or the store started asking for one after the page loaded.
    if (result.error.code === "buzzer_taken") {
      setBuzzerError(copy.buzzerTakenMsg);
      document.getElementById("checkout-buzzer")?.focus();
      return;
    }
    if (result.error.code === "invalid_input" && result.error.details?.field === "buzzerNumber") {
      // The store switched the number on after this page loaded: there is no field to fix it in, so the page says to reload.
      if (!buzzerRules) {
        setFailure({ code: "buzzer_reload", message: "" });
        return;
      }
      setBuzzerError(buzzer.trim() ? copy.buzzerRangeMsg(buzzerRules?.max ?? 99) : copy.buzzerRequiredMsg);
      document.getElementById("checkout-buzzer")?.focus();
      return;
    }
    // The store started requiring a name or phone after the page loaded.
    const refusedContact = result.error.code === "invalid_input" ? result.error.details?.field : undefined;
    if (refusedContact === "customerName" && !customerName.trim()) {
      setNameMissing(true);
      document.getElementById("customer-name")?.focus();
      return;
    }
    if (refusedContact === "customerPhone" && !customerPhone.trim()) {
      setPhoneMissing(true);
      document.getElementById("customer-phone")?.focus();
      return;
    }
    if (result.error.code === "price_changed" && result.error.details) {
      // The refusal carries the server's fresh quote: its line prices replace the old ones too (#389 review).
      applyQuote(result.error.details as unknown as OrderQuote);
      setPriceChanged(true);
      return;
    }
    if (result.error.code === "slot_unavailable") {
      // The slot passed or the store closed that day: fetch the slots again and let the guest pick.
      // The message shows in the picker, not by the bill, so the guest sees why the button waits.
      setPickedSlot(null);
      void loadQuote().then(() => setSlotRefused(true));
      return;
    }
    // The voucher was taken or changed since the quote: price again, which shows why.
    if (result.error.code === "voucher_unavailable") void loadQuote();
    setFailure(result.error);
  }

  function applyVoucher() {
    const code = voucherDraft.trim().toUpperCase();
    if (!/^[A-Z0-9-]{3,24}$/.test(code)) {
      setVoucherDraftError(true);
      return;
    }
    track("order.voucher_chosen", { source: "typed" });
    setPriceChanged(false);
    setFailure(null);
    setVoucherCode(code);
    setVoucherDraft("");
  }

  function removeVoucher() {
    setPriceChanged(false);
    setFailure(null);
    setVoucherCode(null);
  }

  const voucherRefused = Boolean(voucherCode && quote?.voucherError);
  const ready =
    quoteState === "ready" && quote !== null && !voucherRefused && (!online || Boolean(selectedChannel)) && (!scheduled || Boolean(slotAt));
  // The one reason the button waits that is not shown next to it: a pickup time still to pick.
  const waitingForSlot = scheduled && !slotAt && quoteState === "ready";
  const bill = quote ? orderBill(quoteBillInput(quote), copy) : null;
  const asksData = Boolean(buzzerRules) || nameShown || phoneShown || Boolean(signedIn && loyalty?.session);
  const [voucherOpen, setVoucherOpen] = useState(false);
  // Nothing here is required: the fields stay folded until the guest asks for them, or already holds a value or an error.
  const dataOptional = !buzzerRules && !nameRequired && !phoneRequired && !(signedIn && loyalty?.session) && (nameShown || phoneShown);
  const [dataOpened, setDataOpened] = useState(false);
  const dataFolded = dataOptional && !dataOpened && !customerName && !customerPhone && !remember && !nameMissing && !phoneMissing && !phoneError;

  return (
    <>
      {preorder ? (
        <PickupPicker
          preorder={preorder}
          mode={pickupMode}
          onMode={(mode) => {
            setPickupMode(mode);
            setSlotRefused(false);
          }}
          day={pickupDay}
          onDay={(date) => {
            setPickupDay(date);
            pickSlot(null);
          }}
          slotAt={slotAt}
          onSlot={pickSlot}
          refused={slotRefused}
        />
      ) : null}
      {asksData && dataFolded ? (
        <section className="checkout-section checkout-data checkout-data--folded">
          <button className="text-button" type="button" aria-expanded="false" aria-controls="checkout-data-fields" onClick={() => { setDataOpened(true); markStarted(); }}>
            {copy.addContact}
          </button>
        </section>
      ) : asksData ? (
      <section className="checkout-section checkout-data" id="checkout-data-fields" aria-labelledby="data-heading" onFocus={markStarted}>
        <div className="checkout-section__heading"><h2 id="data-heading">{copy.checkoutData}</h2></div>
        {buzzerRules ? (
          <label className="text-field">
            <span>
              {copy.buzzerLabel}
              <em className="text-field__required">{buzzerRules.mode === "required" ? copy.requiredBadge : copy.optionalBadge}</em>
            </span>
            <input
              id="checkout-buzzer"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              maxLength={4}
              value={buzzer}
              onChange={(event) => {
                setBuzzer(event.target.value.replace(/\D/g, ""));
                setBuzzerError(null);
              }}
              required={buzzerRules.mode === "required"}
              aria-invalid={buzzerError ? true : undefined}
              aria-describedby={buzzerError ? "checkout-buzzer-hint checkout-buzzer-error" : "checkout-buzzer-hint"}
            />
            <small id="checkout-buzzer-hint" className="text-field__hint">
              {copy.buzzerHint(buzzerRules.max)}
            </small>
            {buzzerError ? (
              <small id="checkout-buzzer-error" className="text-field__hint text-field__hint--error" role="alert">
                {buzzerError}
              </small>
            ) : null}
          </label>
        ) : null}
        {nameShown ? (
        <label className="text-field">
          <span>
            {copy.nameLabel}
            <em className="text-field__required">{nameRequired ? copy.requiredBadge : copy.optionalBadge}</em>
          </span>
          <input
            id="customer-name"
            value={customerName}
            onChange={(event) => {
              setCustomerName(event.target.value);
              setNameMissing(false);
            }}
            maxLength={40}
            placeholder={nameRequired ? copy.namePlaceholderRequired : copy.namePlaceholder}
            autoComplete="given-name"
            required={nameRequired}
            aria-invalid={nameMissing || undefined}
            aria-describedby={nameMissing ? "customer-name-error" : undefined}
          />
          {nameMissing ? (
            <small id="customer-name-error" className="text-field__hint text-field__hint--error" role="alert">
              {copy.nameMissing}
            </small>
          ) : null}
        </label>
        ) : null}
        {signedIn && loyalty?.session ? (
          <p className="text-field__hint loyalty-sheet__note">
            {(stampMode ? copy.loyalty.stamps.phoneFromSession : copy.loyalty.phoneFromSession)(loyalty.session.phone)}
          </p>
        ) : phoneShown ? (
        <label className="text-field">
          <span>
            {phoneRequired ? copy.phoneLabelRequired : stampMode ? copy.phoneLabelStamps : copy.phoneLabel}
            <em className="text-field__required">{phoneRequired ? copy.requiredBadge : copy.optionalBadge}</em>
          </span>
          <input
            id="customer-phone"
            type="tel"
            inputMode="tel"
            value={customerPhone}
            onChange={(event) => {
              setCustomerPhone(event.target.value);
              setPhoneError(false);
              setPhoneMissing(false);
            }}
            onBlur={() => {
              const phone = normalizePhone(customerPhone);
              if (phone !== quotedPhone && (phone || !customerPhone.trim())) setQuotedPhone(phone);
            }}
            maxLength={20}
            autoComplete="tel"
            placeholder={phoneRequired ? copy.phonePlaceholderRequired : copy.phonePlaceholder}
            required={phoneRequired}
            aria-invalid={phoneError || phoneMissing || undefined}
            aria-describedby={receiptHint ? "customer-phone-hint customer-phone-receipt" : "customer-phone-hint"}
          />
          <small id="customer-phone-hint" className={phoneError || phoneMissing ? "text-field__hint text-field__hint--error" : "text-field__hint"} aria-live="polite">
            {phoneMissing
              ? copy.phoneMissing
              : phoneError
                ? copy.phoneInvalid
                : tenant.testMode === "on"
                  ? stampMode
                    ? copy.testPhoneHintStamps
                    : copy.testPhoneHint
                  : stampMode
                    ? copy.phoneHintStamps
                    : copy.phoneHint}
          </small>
          {receiptHint ? (
            <small id="customer-phone-receipt" className="text-field__hint">
              {onBill ? copy.phoneReceiptHintBill : copy.phoneReceiptHint}
            </small>
          ) : null}
        </label>
        ) : null}
        {canRemember ? (
          <label className="checkbox-field">
            <input type="checkbox" checked={remember} onChange={(event) => toggleRemember(event.target.checked)} aria-describedby="remember-contact-hint" />
            <span>
              {copy.rememberContact}
              <small id="remember-contact-hint" className="text-field__hint">{copy.rememberContactHint}</small>
            </span>
          </label>
        ) : null}
      </section>
      ) : null}
      {formFields.length ? <OrderFormFields fields={formFields} answers={answers} errors={answerErrors} onChange={answer} /> : null}
      <section className="checkout-section" aria-labelledby="payment-method-heading">
        {online ? (
          <>
            <PaymentIntro payment="online" />
            {paymentChannels.length ? null : <p className="checkout-caption" role="status">{copy.noPaymentForTotal}</p>}
            <PaymentMethodsV2 channels={paymentChannels} selected={selectedChannel} labelledBy="payment-method-heading" onSelect={chooseChannel} banks={banks} bank={bank} onBank={setChosenBank} />
            {limitNote ? <p className="checkout-caption" role="status">{limitNote}</p> : null}
          </>
        ) : (
          <PaymentIntro payment={asked} scheduled={scheduled} />
        )}
      </section>
      {loyalty?.available ? (
        <section className="checkout-section checkout-voucher" aria-labelledby="voucher-heading">
          <h2 id="voucher-heading" className="checkout-voucher__title">{copy.voucherRow}</h2>
          {voucherCode ? (
            <div className="voucher-field">
              <div className="voucher-applied">
                <span><Ticket size={17} aria-hidden="true" />{copy.loyalty.voucherApplied(voucherCode)}</span>
                <button className="icon-button icon-button--plain" type="button" onClick={removeVoucher} aria-label={copy.loyalty.removeVoucher(voucherCode)}><X size={18} aria-hidden="true" /></button>
              </div>
              <VoucherRefusal
                copy={copy}
                locale={locale}
                error={quote?.voucherError ?? null}
                verificationAvailable={Boolean(loyalty?.verificationAvailable)}
                onVerify={() => setLoyaltyOpen(true)}
              />
            </div>
          ) : !voucherOpen ? (
            <button className="checkout-voucher__open" type="button" aria-expanded="false" onClick={() => setVoucherOpen(true)}>{copy.voucherUse} <ChevronRight size={16} aria-hidden="true" /></button>
          ) : signedIn ? (
            <div className="voucher-field">
              <div className="voucher-field__row">
                <label className="text-field">
                  <span>{copy.loyalty.voucherLabel}</span>
                  <input
                    value={voucherDraft}
                    onChange={(event) => {
                      setVoucherDraft(event.target.value);
                      setVoucherDraftError(false);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        applyVoucher();
                      }
                    }}
                    maxLength={24}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={copy.loyalty.voucherPlaceholder}
                    aria-invalid={voucherDraftError || undefined}
                    aria-describedby={voucherDraftError ? "voucher-error" : undefined}
                  />
                </label>
                <button className="secondary-button" type="button" onClick={applyVoucher} disabled={!voucherDraft.trim()}>{copy.loyalty.applyVoucher}</button>
              </div>
              {voucherDraftError ? <small id="voucher-error" className="text-field__hint text-field__hint--error" role="alert">{copy.loyalty.voucherInvalid}</small> : null}
              {loyalty.member?.vouchers.length ? <button className="text-button" type="button" aria-haspopup="dialog" onClick={() => setLoyaltyOpen(true)}>{copy.loyalty.myVouchers}</button> : null}
            </div>
          ) : (
            <div className="voucher-field">
              <p className="loyalty-sheet__note">{copy.loyalty.voucherNeedsSignIn}</p>
              <button className="secondary-button" type="button" aria-haspopup="dialog" onClick={() => setLoyaltyOpen(true)}>{copy.loyalty.signInForVoucher}</button>
            </div>
          )}
        </section>
      ) : null}
      <section className="checkout-section checkout-bill" aria-live="polite" aria-busy={quoteState === "loading"} aria-labelledby="bill-heading">
        <div className="checkout-section__heading"><h2 id="bill-heading">{copy.breakdown}</h2></div>
        {quoteState === "loading" ? <ServingLoader scene="wok" size="sm" label={copy.quoting} className="checkout-bill__cooking" /> : null}
        {quoteState === "failed" && !failure ? <div className="checkout-bill__loading"><p>{copy.quoteFailed}</p><button className="secondary-button" type="button" onClick={() => void loadQuote()}>{copy.retry}</button></div> : null}
        {quote ? (
          <dl className={quoteState === "loading" ? "checkout-bill__rows checkout-bill__rows--stale" : "checkout-bill__rows"}>
            {/* The same rows as the guest's order screens (#288): they add up to the total; a charge already inside the prices comes after it. */}
            {bill?.rows.map((row, index) => <div className={row.kind === "discount" ? "checkout-bill__discount" : undefined} key={`${index}-${row.label}`}><dt>{row.label}</dt><dd>{row.amount}</dd></div>)}
            <div className="checkout-bill__total"><dt>{copy.total}</dt><dd><AnimatedRupiah value={quote.grandTotal} /></dd></div>
            {bill?.included.map((row, index) => <div className="checkout-bill__included" key={`${index}-${row.label}`}><dt>{row.label}</dt><dd>{row.amount}</dd></div>)}
          </dl>
        ) : null}
        {quote?.discountTotal ? <p className="promo-savings">{copy.savings(formatIdr(quote.discountTotal))}</p> : null}
        {quote?.memberPromotions?.length ? <p className="checkout-bill__member-note">{copy.memberPromoNote(quote.memberPromotions.join(", "))}</p> : null}
        {priceChanged ? <p className="checkout-alert checkout-alert--notice" role="status"><AlertCircle size={17} aria-hidden="true" />{copy.priceChanged}</p> : null}
        {failure ? (
          <OrderErrorV2 code={failure.code} message={failureText(failure)} onRetry={() => void submit()} onCart={() => { const heading = document.getElementById("my-order-heading"); heading?.scrollIntoView({ block: "start" }); heading?.focus(); }} onMenu={() => router.push(`/order/${tenant.slug}/menu`)} />
        ) : null}
      </section>
      <StoreNotice compact />
      <div className="payment-dock">
        <div><span>{copy.total}</span><strong>{quote ? <AnimatedRupiah value={quote.grandTotal} /> : "…"}</strong></div>
        <button
          className="primary-button"
          type="button"
          onClick={() => void submit()}
          disabled={!ready || sending || Boolean(orderingBlock)}
          aria-busy={sending}
          aria-describedby={waitingForSlot ? "pickup-wait" : undefined}
        >
          {sending ? <ServingSpinner /> : null}
          {checkoutButtonText(copy, { online, sending, grandTotal: quote?.grandTotal ?? null })}
        </button>
        {waitingForSlot ? <p id="pickup-wait">{copy.pickup.choose}</p> : null}
      </div>
    </>
  );
}

/**
 * Why the server refused the voucher at checkout. A voucher needs a number verified by WhatsApp code
 * (ADR-064, ADR-067): with a sender, "Verifikasi nomor" opens the sheet that sends the code. Without one
 * (WhatsApp not connected) the sheet cannot, so the guest reads one sentence about the voucher instead of the
 * server's "verify with a code" next to a sentence saying there is no code (#395 review). Exported for
 * the DOM test.
 */
export function VoucherRefusal({
  copy,
  locale,
  error,
  verificationAvailable,
  onVerify,
}: {
  copy: OrderingCopy;
  locale: Locale;
  error: { code: string; message: string } | null;
  verificationAvailable: boolean;
  onVerify: () => void;
}) {
  if (!error) return null;
  const needsCode = error.code === "verification_required";
  // The server writes Indonesian, with amounts such as the minimum spend; other languages read the
  // reason by its code, or the general sentence for a code the page does not know yet (#424 review).
  const translated = copy.voucherReasons[error.code as VoucherRefusalCode] ?? copy.orderError.voucher_unavailable;
  const message = needsCode && !verificationAvailable ? copy.loyalty.voucherNeedsVerification : locale === "id" ? error.message : translated;
  return (
    <>
      <p className="checkout-alert" role="alert"><AlertCircle size={17} aria-hidden="true" />{message}</p>
      {needsCode && verificationAvailable ? (
        <button className="secondary-button" type="button" aria-haspopup="dialog" onClick={onVerify}>{copy.loyalty.verifyForVoucher}</button>
      ) : null}
    </>
  );
}

export function CheckoutExperience() {
  const router = useMotionRouter();
  const { tenant, cart, copy, orderingBlock, entry } = useOrder();
  const serviceMode = cart.serviceMode ?? tenant.serviceModes[0];
  // The server's price per line from ServerCheckout's quote, kept with the cart it priced (#389).
  const [quotedLines, setQuotedLines] = useState<QuotedLines | null>(null);
  const linePrices = checkoutLineTotals(cart.lines, quotedLines, cartSignature(serviceMode ?? null, cart.lines));
  const [priceNoticeShown, setPriceNoticeShown] = useState(false);
  // Real checkout for counter and bill orders, and for online ones once the merchant's gateway is
  // connected; without one the guest pays at the counter (ADR-034). The demo is for the fixture menu in
  // development only (#162).
  const mode = checkoutMode(tenant, serviceMode, process.env.NODE_ENV);
  const serverPayment = mode.kind === "server" ? mode.payment : null;
  const demoCheckout = mode.kind === "demo";
  const total = getCartTotal(cart.lines);
  // Channels where no method's range in Studio covers this total are left out.
  const paymentChannels = tenant.paymentChannels.filter((channel) => {
    const ranges = tenant.paymentLimits?.[channel];
    return !ranges || ranges.some((range) => amountInRange(range, total));
  });
  const [chosenChannel, setSelectedChannel] = useState<PaymentChannel | undefined>(paymentChannels[0]);
  const selectedChannel = chosenChannel && paymentChannels.includes(chosenChannel) ? chosenChannel : paymentChannels[0];
  const [showPaymentDemo, setShowPaymentDemo] = useState(false);
  const menuHref = `/order/${tenant.slug}/menu`;

  // Opened with nothing in the cart (a reload, or a shared link): point back to the menu instead of
  // offering a Rp0 payment.
  if (!cart.lines.length) {
    return (
      <div className="checkout-screen">
        <header className="page-header"><button className="icon-button icon-button--plain" type="button" onClick={() => router.push(menuHref)} aria-label={copy.back}><ArrowLeft size={22} aria-hidden="true" /></button><h1>{copy.orderPageTitle}</h1><LanguageToggle /></header>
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
      <header className="page-header"><button className="icon-button icon-button--plain" type="button" onClick={() => router.push(menuHref)} aria-label={copy.back}><ArrowLeft size={22} aria-hidden="true" /></button><h1>{copy.orderPageTitle}</h1><span className="checkout-header__end">{entry.table ? <span className="service-chip table-chip">{copy.tableLabel} {entry.table.code}</span> : null}<LanguageToggle /></span></header>
      <PendingPayNotice />
      <OrderItems linePrices={linePrices} priceNoticeShown={priceNoticeShown} />
      {serverPayment ? null : <div className="checkout-total"><span>{copy.total}</span><strong>{formatIdr(total)}</strong></div>}
      {serverPayment ? <ServerCheckout payment={serverPayment} onLinePrices={setQuotedLines} onPriceChanged={setPriceNoticeShown} /> : !demoCheckout ? (
        <section className="checkout-section" aria-labelledby="checkout-off-heading">
          <div className="empty-state empty-state--checkout" role="status">
            <h2 id="checkout-off-heading">{orderingBlock === "no_payment" ? copy.noPaymentMethodTitle : copy.checkoutOffTitle}</h2>
            <p>{orderingBlock === "no_payment" ? copy.noPaymentMethodBody : copy.checkoutOffBody}</p>
            <button className="secondary-button" type="button" onClick={() => router.push(menuHref)}>{copy.browseMenu}</button>
          </div>
        </section>
      ) : <>
      <section className="checkout-section" aria-labelledby="payment-method-heading">
        <div className="checkout-section__heading"><p className="eyebrow">{copy.payment}</p><h2 id="payment-method-heading">{copy.chooseDemoMethod}</h2><p>{copy.demoMethodsNote}</p></div>
        {paymentChannels.length ? null : <p className="checkout-caption" role="status">{copy.noPaymentForTotal}</p>}<div className="payment-options">{paymentChannels.map((channel) => { const PaymentIcon = channelIcons[channel]; return <label className="payment-option" key={channel}><span className="payment-option__icon" aria-hidden="true"><PaymentIcon size={21} /></span><span><strong>{copy.channelTitle[channel]}</strong><small>{copy.channelSubtitle[channel]}</small></span><input type="radio" name="payment-channel" checked={selectedChannel === channel} onChange={() => { track("order.payment_channel_selected", { channel }); setSelectedChannel(channel); }} /></label>; })}</div>
      </section>
      <StoreNotice compact />
      <div className="payment-dock"><div><span>{copy.total}</span><strong>{formatIdr(total)}</strong></div><button className="primary-button" type="button" disabled={Boolean(orderingBlock) || !selectedChannel} onClick={() => { if (!selectedChannel) return; track("order.payment_opened", { channel: selectedChannel, total_rupiah: total, demo: true }); setShowPaymentDemo(true); }}>{copy.openPaymentDemo}</button><p>{copy.demoOnly}</p></div>
      {showPaymentDemo && selectedChannel ? <DemoPaymentSheet channel={selectedChannel} total={total} onClose={() => { track("order.payment_cancelled", { channel: selectedChannel }); setShowPaymentDemo(false); }} /> : null}
      </>}
    </div>
  );
}
