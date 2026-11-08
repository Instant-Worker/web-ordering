"use client";

import { ArrowLeftRight, Clock, ConciergeBell, Minus, PauseCircle, Plus, ReceiptText, ShoppingBag, Store, Trash2, UtensilsCrossed } from "lucide-react";
import { dishRoom, findPlainLine, formatIdr } from "@/lib/ordering/cart";
import type { GuestPayment, MenuItem, MenuSnapshot, ServiceMode } from "@/types/ordering";
import { useRef, type CSSProperties } from "react";
import { flyToCart } from "./motion";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";

const noticeIcon = { view_only: Store, no_payment: Store, paused: PauseCircle, closed_day: Store, outside_hours: Clock } as const;

/** Tells guests why they cannot order right now (e-menu, paused, closed); nothing when they can. */
export function StoreNotice({ compact = false }: { compact?: boolean }) {
  const { orderingBlock, storeMessage, copy } = useOrder();
  if (!orderingBlock) return null;
  const Icon = noticeIcon[orderingBlock];
  const notice = copy.storeNotice[orderingBlock];
  return (
    <section className={compact ? "store-notice store-notice--compact" : "store-notice"} role="status" data-block={orderingBlock}>
      <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
      <div>
        <strong>{notice.title}</strong>
        {/* The merchant's own words, shown as written whatever the guest's language. */}
        {storeMessage ? <q className="store-notice__message">{storeMessage}</q> : null}
        <p>{notice.body}</p>
      </div>
    </section>
  );
}

/**
 * The top of checkout's payment step: paid online first, at the counter, or on the table's bill.
 * Servana Studio's store preview renders the same component.
 */
export function PaymentIntro({ payment, scheduled = false }: { payment: GuestPayment | "none"; /** A scheduled pickup (ADR-043): the kitchen gets it shortly before. */ scheduled?: boolean }) {
  const { copy } = useOrder();
  // Priced at Rp0 (#534): nothing to pay, at the counter, on the bill or online.
  if (payment === "none") {
    return (
      <>
        <div className="checkout-section__heading"><p className="eyebrow">{copy.payment}</p><h2 id="payment-method-heading">{copy.nothingDueTitle}</h2></div>
        <div className="pay-counter-card"><span className="pay-counter-card__icon" aria-hidden="true"><ReceiptText size={22} /></span><p>{copy.nothingDueBody}</p></div>
      </>
    );
  }
  if (payment === "online") {
    return <div className="checkout-section__heading"><p className="eyebrow">{copy.payment}</p><h2 id="payment-method-heading">{copy.payOnlineTitle}</h2><p>{copy.payOnlineBody}</p></div>;
  }
  const Icon = payment === "bill" ? ReceiptText : Store;
  return (
    <>
      <div className="checkout-section__heading"><p className="eyebrow">{copy.payment}</p><h2 id="payment-method-heading">{payment === "bill" ? copy.payOnBillTitle : copy.payAtCounterTitle}</h2></div>
      <div className="pay-counter-card"><span className="pay-counter-card__icon" aria-hidden="true"><Icon size={22} /></span><p>{payment === "bill" ? copy.payOnBillBody : scheduled ? copy.pickup.payAtCounterBody : copy.payAtCounterBody}</p></div>
    </>
  );
}

export function LanguageToggle() {
  const { locale, setLocale, copy } = useOrder();
  return (
    <button
      className="language-toggle"
      data-locale={locale}
      type="button"
      onClick={() => setLocale(locale === "id" ? "en" : "id")}
      aria-label={copy.switchLanguage}
    >
      <span className={locale === "id" ? "language-toggle__active" : undefined}>ID</span>
      {" "}
      <span className={locale === "en" ? "language-toggle__active" : undefined}>EN</span>
    </button>
  );
}

const serviceModeIcons: Record<ServiceMode, typeof ShoppingBag> = {
  DINE_IN: UtensilsCrossed,
  TAKEAWAY: ShoppingBag,
};

/** A small chip showing dine in or takeaway; tapping it switches to the other mode. */
export function ServiceModeChip() {
  const { tenant, cart, setServiceMode, copy, entry } = useOrder();
  const current = cart.serviceMode ?? tenant.serviceModes[0];
  if (!current) return null;
  // An order mode such as room service is the link's only way to order, so it is named, not switched.
  if (entry.modeName) {
    return (
      <span className="service-chip">
        <ConciergeBell size={14} aria-hidden="true" />
        {entry.modeName}
      </span>
    );
  }
  const Icon = serviceModeIcons[current];
  const canSwitch = tenant.serviceModes.length > 1;
  const next = tenant.serviceModes[(tenant.serviceModes.indexOf(current) + 1) % tenant.serviceModes.length];

  if (!canSwitch) {
    return (
      <span className="service-chip">
        <Icon size={14} aria-hidden="true" />
        {copy.serviceModeShort[current]}
      </span>
    );
  }

  return (
    <button
      className="service-chip"
      type="button"
      onClick={() => setServiceMode(next)}
      aria-label={copy.switchServiceMode(copy.serviceMode[current], copy.serviceMode[next])}
    >
      <span className="service-chip__label" key={current}>
        <Icon size={14} aria-hidden="true" />
        {copy.serviceModeShort[current]}
      </span>
      <ArrowLeftRight size={12} aria-hidden="true" className="service-chip__swap" />
    </button>
  );
}

/**
 * A "+" on the stepper sooner than this after "Tambah" is the second tap of a double tap, landing on the
 * stepper that replaced the button under the finger, not a second portion. Taps on "+" itself all count.
 */
export const QUICK_ADD_REPEAT_MS = 300;

/**
 * The add button on a dish. Dishes without customizations go straight into the
 * cart and then show a stepper; dishes with customizations open their sheet.
 */
export function DishAddControl({
  menu,
  menuItem,
  onCustomize,
  onAdded,
}: {
  menu: MenuSnapshot;
  menuItem: MenuItem;
  onCustomize: (menuItem: MenuItem) => void;
  /** Called once "Tambah" put the dish in the cart (not for the stepper's "+"); Kak Servi asks for an offer then. */
  onAdded?: (menuItem: MenuItem) => void;
}) {
  const { cart, copy, quickAdd, quickRemove, orderingBlock, entry } = useOrder();
  // When "Tambah" last added this dish. It turns into the stepper under the finger, so a double tap lands
  // its second tap on "+"; that one tap is dropped. Fast taps on "+" itself are never dropped (#376).
  const firstAddRef = useRef(Number.NEGATIVE_INFINITY);
  if (!menuItem.available || orderingBlock) return null;

  const needsChoices = menuItem.modifierGroups.length > 0;
  const add = (button: HTMLElement, from: "button" | "stepper") => {
    const now = Date.now();
    if (from === "button") firstAddRef.current = now;
    else if (now - firstAddRef.current < QUICK_ADD_REPEAT_MS) return;
    quickAdd(menu, menuItem);
    flyToCart(button, menuItem.hasDishPhoto ? menuItem.imageSrc : null);
    if (from === "button") onAdded?.(menuItem);
  };
  const plainLine = needsChoices ? undefined : findPlainLine(cart.lines, menuItem.id);
  // The store's maximum per dish (#216) counts every line of the dish, noted or with choices.
  const limit = entry.maxQtyPerItem;
  const limitText = limit !== undefined && dishRoom(cart.lines, menuItem.id, limit) === 0 ? copy.qtyLimit(limit, menuItem.name) : undefined;
  const atLimit = limitText !== undefined;

  if (plainLine) {
    const DecreaseIcon = plainLine.quantity === 1 ? Trash2 : Minus;
    return (
      <span className="dish-stepper">
        <button
          type="button"
          onClick={() => quickRemove(menuItem.id)}
          aria-label={`${plainLine.quantity === 1 ? copy.remove : copy.decrease}: ${menuItem.name}`}
        >
          <DecreaseIcon size={16} aria-hidden="true" />
        </button>
        <span className="dish-stepper__count" key={plainLine.quantity} aria-live="polite" aria-label={`${menuItem.name}, ${copy.quantity(plainLine.quantity)}`}>{plainLine.quantity}</span>
        <button
          type="button"
          onClick={(event) => add(event.currentTarget, "stepper")}
          disabled={atLimit}
          aria-label={`${copy.increase}: ${menuItem.name}`}
          title={limitText}
        >
          <Plus size={16} aria-hidden="true" />
        </button>
      </span>
    );
  }

  return (
    <button
      className={needsChoices ? "dish-add dish-add--choices" : "dish-add"}
      type="button"
      onClick={(event) => (needsChoices ? onCustomize(menuItem) : add(event.currentTarget, "button"))}
      // A dish with choices still opens its sheet, which says why it cannot be added.
      disabled={!needsChoices && atLimit}
      title={needsChoices ? undefined : limitText}
      aria-label={copy.addDish(menuItem.name)}
    >
      <Plus size={18} aria-hidden="true" />
      {needsChoices ? <span>{copy.customize}</span> : null}
    </button>
  );
}

export function PairingRail({
  menu,
  suggestions,
  onOpen,
  headingId,
}: {
  menu: MenuSnapshot;
  suggestions: MenuItem[];
  onOpen: (menuItem: MenuItem) => void;
  headingId: string;
}) {
  const { copy } = useOrder();
  if (!suggestions.length) return null;

  return (
    <section className="pairing-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{copy.pairingTitle}</h2>
      <div className="pairing-rail">
        {suggestions.map((menuItem, index) => (
          <article className="pairing-card" key={menuItem.id} style={{ "--i": index } as CSSProperties}>
            <button className="pairing-card__open" type="button" onClick={() => onOpen(menuItem)} aria-label={copy.openDish(menuItem.name)}>
              <PreviewArtwork menuItem={menuItem} variant="compact" />
            </button>
            <span className="pairing-card__copy">
              <strong>{menuItem.name}</strong>
              <small>{formatIdr(menuItem.priceRupiah)}</small>
            </span>
            <DishAddControl menu={menu} menuItem={menuItem} onCustomize={onOpen} />
          </article>
        ))}
      </div>
    </section>
  );
}
