"use client";

import { AlertCircle, ArrowLeft, ListChecks, MessageSquareText, PencilLine, Plus, ShoppingBag, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { dishQuantity, dishRoom, formatIdr, getCartLineTotal, getCartQuantity, getCartTotal, noteTwin, selectionsOfLine } from "@/lib/ordering/cart";
import { firstShortfall } from "@/lib/ordering/customization-v2";
import { checkoutLineTotals } from "@/lib/ordering/checkout-lines";
import { cartSignature, requestQuote } from "@/lib/ordering/guest-order";
import { track } from "@/lib/telemetry/browser";
import { motionV2 } from "@/lib/motion";
import { getPairingSuggestions } from "@/lib/ordering/pairing";
import type { CartLine, MenuItem, OrderQuote } from "@/types/ordering";
import { CartChoicesV2 } from "./CartChoicesV2";
import { CartOffer } from "./CartOffer";
import { ItemSheet } from "./ItemSheet";
import { NoteField } from "./NoteField";
import { AnimatedRupiah, prefersReducedMotion } from "./motion";
import { LanguageToggle, PairingRail, ServiceModeChip, StoreNotice } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";
import { QuantityControl } from "./QuantityControl";
import { useMotionRouter } from "./RouteTransition";

export function CartExperience() {
  const router = useMotionRouter();
  const { tenant, menu, cart, copy, entry, updateLineQuantity, updateLineNote, orderingBlock } = useOrder();
  const [activeItem, setActiveItem] = useState<MenuItem | null>(null);
  // While an offer shows, the cart carries one block of suggestions, not two.
  const [offerShown, setOfferShown] = useState(false);
  // The cart line whose choices the guest is changing, in the same sheet the dish opened in (ORD2-12e).
  const [editing, setEditing] = useState<{ line: CartLine; item: MenuItem } | null>(null);
  // Where focus goes when the sheet closes: the saved line, or the twin it merged into, whose button the opener is not (#905 review).
  const editFocusId = useRef<string | null>(null);
  const [removingIds, setRemovingIds] = useState<string[]>([]);
  // The line whose note is open for editing, and what the guest has typed so far (#367).
  const [noteEdit, setNoteEdit] = useState<{ lineId: string; text: string } | null>(null);
  // No note editing when the store turned notes off: the server would refuse the note.
  const notesAllowed = entry.itemNotes !== false;

  /**
   * Closes the note editor and puts focus back on the line's note button. When the saved note makes the
   * line the same as another one, the two merge and this line is gone, so focus goes to the twin's (#500 review).
   */
  function closeNoteEdit(lineId: string, save: boolean) {
    const targetId = save && noteEdit ? (noteTwin(cart.lines, lineId, noteEdit.text)?.id ?? lineId) : lineId;
    if (save && noteEdit) updateLineNote(lineId, noteEdit.text);
    setNoteEdit(null);
    window.requestAnimationFrame(() => document.getElementById(`note-edit-${targetId}`)?.focus());
  }

  // Let a removed line fold away before it leaves the cart.
  function changeQuantity(lineId: string, quantity: number) {
    if (quantity > 0 || prefersReducedMotion()) {
      updateLineQuantity(lineId, quantity);
      return;
    }
    setRemovingIds((ids) => [...ids, lineId]);
    window.setTimeout(() => {
      updateLineQuantity(lineId, 0);
      setRemovingIds((ids) => ids.filter((id) => id !== lineId));
    }, motionV2.quick);
  }
  const { quote: promoQuote, unitPrices } = useCartQuote();
  // The server's price for each line once its quote differs from what the cart holds, e.g. back from
  // checkout after Studio changed a price (#520); the cart's own prices otherwise.
  const linePrices = cartLineTotals(cart.lines, promoQuote, unitPrices);
  const total = promoQuote ? promoQuote.subtotal : linePrices.totals.reduce((sum, value) => sum + value, 0);
  const discountTotal = promoQuote?.discountTotal ?? 0;
  const totals = { line_count: cart.lines.length, item_count: getCartQuantity(cart.lines), subtotal_rupiah: total };
  // The cart as the guest found it when the page opened.
  const [openedWith] = useState(totals);
  useEffect(() => track("order.cart_viewed", openedWith), [openedWith]);
  const openPairing = useCallback((menuItem: MenuItem) => {
    track("order.dish_viewed", {
      dish_id: menuItem.id,
      dish_name: menuItem.name,
      category_id: menuItem.categoryId,
      price_rupiah: menuItem.priceRupiah,
      available: menuItem.available,
      source: "cart_pairing",
    });
    setActiveItem(menuItem);
  }, []);
  const suggestions = menu && cart.lines.length ? getPairingSuggestions(menu, cart.lines) : [];
  const menuHref = `/order/${tenant.slug}/menu`;

  return (
    <div className="cart-screen">
      <header className="page-header">
        <button className="icon-button icon-button--plain" type="button" onClick={() => router.push(menuHref)} aria-label={copy.back}>
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
        <h1>{copy.cartTitle}</h1>
        <LanguageToggle />
      </header>

      <section className="cart-paper" aria-labelledby="my-order-heading">
        <div className="cart-paper__heading">
          <ShoppingBag size={23} aria-hidden="true" />
          <h2 id="my-order-heading">{copy.myOrder}</h2>
          {entry.table ? <span className="service-chip table-chip cart-paper__table">{copy.tableLabel} {entry.table.code}</span> : null}
        </div>

        {cart.lines.length ? (
          <>
            <div className="cart-lines">
              {cart.lines.map((line, index) => {
                const menuItem = menu.menuItems.find((item) => item.id === line.menuItemId);
                // What a group in this line still needs, e.g. when the menu changed under a saved cart.
                const missing = menuItem ? firstShortfall(menuItem.modifierGroups, selectionsOfLine(line.selectedModifierOptions)) : null;
                const editable = menuItem !== undefined && menuItem.available && menuItem.modifierGroups.length > 0;
                return (
                  <article
                    className={removingIds.includes(line.id) ? "cart-line cart-line--removing" : "cart-line"}
                    key={line.id}
                    data-line-id={line.id}
                    style={{ "--i": Math.min(index, 6) } as CSSProperties}
                  >
                    <div className="cart-line__top">
                      <div>
                        <h3>{line.menuItemName}</h3>
                        <CartChoicesV2 options={line.selectedModifierOptions} empty={copy.noChoices} />
                        {missing ? (
                          <p className="v2-cart-line__missing" role="status">
                            <span className="status-chip">{copy.stepNeeded}</span>
                            {copy.pickMoreIn(missing.need, missing.group.name)}
                          </p>
                        ) : null}
                      </div>
                      {menuItem ? <PreviewArtwork menuItem={menuItem} variant="compact" /> : null}
                    </div>
                    {editable ? (
                      <button
                        className={missing ? "v2-cart-line__edit v2-cart-line__edit--needed" : "v2-cart-line__edit"}
                        id={`edit-choices-${line.id}`}
                        type="button"
                        aria-label={copy.editChoicesFor(line.menuItemName)}
                        onClick={() => {
                          editFocusId.current = line.id;
                          setEditing({ line, item: menuItem });
                        }}
                      >
                        <ListChecks size={15} aria-hidden="true" />
                        {copy.editChoices}
                      </button>
                    ) : null}
                    {noteEdit?.lineId === line.id ? (
                      <div className="cart-line__note-editor">
                        <NoteField
                          id={`note-${line.id}`}
                          value={noteEdit.text}
                          onChange={(text) => setNoteEdit({ lineId: line.id, text })}
                          autoFocus
                        />
                        <div className="cart-line__note-actions">
                          <button className="secondary-button" type="button" onClick={() => closeNoteEdit(line.id, false)}>
                            {copy.cancelNote}
                          </button>
                          <button className="primary-button" type="button" onClick={() => closeNoteEdit(line.id, true)}>
                            {copy.saveNote}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {line.note ? (
                          <p className="cart-line__note">
                            <MessageSquareText size={16} aria-hidden="true" />
                            {line.note}
                          </p>
                        ) : null}
                        {notesAllowed ? (
                          <button
                            className="cart-line__note-edit"
                            id={`note-edit-${line.id}`}
                            type="button"
                            aria-label={line.note ? copy.editNoteFor(line.menuItemName) : copy.addNoteFor(line.menuItemName)}
                            onClick={() => setNoteEdit({ lineId: line.id, text: line.note })}
                          >
                            <PencilLine size={15} aria-hidden="true" />
                            {line.note ? copy.editNote : copy.addNote}
                          </button>
                        ) : line.note ? (
                          // Notes turned off after the guest wrote one: the server would refuse it, so the guest can take it out (#428).
                          <button
                            className="cart-line__note-edit"
                            type="button"
                            aria-label={copy.removeNoteFor(line.menuItemName)}
                            onClick={(event) => {
                              // The button leaves with the note; keep focus on the line's controls. When the line
                              // merges into its twin it is unmounted, so focus goes to the twin that took it in.
                              const targetId = noteTwin(cart.lines, line.id, "")?.id ?? line.id;
                              const list = event.currentTarget.closest(".cart-lines");
                              updateLineNote(line.id, "");
                              window.requestAnimationFrame(() => {
                                const target = [...(list?.querySelectorAll<HTMLElement>(".cart-line") ?? [])].find((el) => el.dataset.lineId === targetId);
                                target?.querySelector<HTMLElement>(".cart-line__actions button")?.focus();
                              });
                            }}
                          >
                            <X size={15} aria-hidden="true" />
                            {copy.removeNote}
                          </button>
                        ) : null}
                      </>
                    )}
                    <div className="cart-line__actions">
                      <strong><AnimatedRupiah value={linePrices.totals[index] ?? getCartLineTotal(line)} /></strong>
                      <QuantityControl
                        compact
                        quantity={line.quantity}
                        max={line.quantity + dishRoom(cart.lines, line.menuItemId, entry.maxQtyPerItem)}
                        limit={entry.maxQtyPerItem}
                        dishName={line.menuItemName}
                        onDecrease={() => changeQuantity(line.id, line.quantity - 1)}
                        onIncrease={() => changeQuantity(line.id, line.quantity + 1)}
                      />
                    </div>
                    {entry.maxQtyPerItem !== undefined && dishRoom(cart.lines, line.menuItemId, entry.maxQtyPerItem) === 0 ? (
                      <p className="qty-limit-note">
                        {/* Over the limit only when the cart was saved before the store lowered it (#267). */}
                        {dishQuantity(cart.lines, line.menuItemId) > entry.maxQtyPerItem
                          ? copy.qtyOver(entry.maxQtyPerItem, [line.menuItemName])
                          : copy.qtyLimit(entry.maxQtyPerItem, line.menuItemName)}
                      </p>
                    ) : null}
                  </article>
                );
              })}
            </div>
            {linePrices.changed ? (
              <p className="checkout-alert checkout-alert--notice" role="status">
                <AlertCircle size={17} aria-hidden="true" />
                {copy.linePricesUpdated}
              </p>
            ) : null}
            <button className="cart-add-more" type="button" onClick={() => router.push(menuHref)}>
              <Plus size={18} aria-hidden="true" />
              {copy.addMore}
            </button>
          </>
        ) : (
          <div className="empty-state empty-state--cart">
            <ShoppingBag size={27} aria-hidden="true" />
            <h2>{copy.emptyCartTitle}</h2>
            <p>{copy.emptyCartBody}</p>
            <button className="secondary-button" type="button" onClick={() => router.push(menuHref)}>
              {copy.browseMenu}
            </button>
          </div>
        )}
      </section>

      {menu && cart.lines.length ? <CartOffer onCustomize={openPairing} onShown={setOfferShown} /> : null}

      {menu && !offerShown ? <PairingRail menu={menu} suggestions={suggestions} onOpen={openPairing} headingId="cart-pairing-heading" /> : null}

      {cart.lines.length ? (
        <>
          <section className="cart-summary" aria-label={copy.orderSummary}>
            <div>
              <span>{copy.serviceModeLabel}</span>
              <ServiceModeChip />
            </div>
            <div>
              <span>{copy.subtotal}</span>
              <strong><AnimatedRupiah value={total} /></strong>
            </div>
            {promoQuote?.discounts.map((discount, index) => (
              <div className="cart-summary__discount" key={`${index}-${discount.name}`}>
                <span>{discount.name}</span>
                <strong>−{formatIdr(discount.amount)}</strong>
              </div>
            ))}
            {discountTotal ? <p className="promo-savings">{copy.savings(formatIdr(discountTotal))}</p> : null}
            <p>{discountTotal ? `${copy.taxNote} ${copy.promoNote}` : copy.taxNote}</p>
          </section>
          <StoreNotice compact />

          <div className="checkout-dock">
            <div className="checkout-dock__total">
              <span>{copy.total}</span>
              <strong><AnimatedRupiah value={total - discountTotal} /></strong>
            </div>
            <button
              className="primary-button"
              type="button"
              disabled={Boolean(orderingBlock)}
              onClick={() => {
                track("order.checkout_started", totals);
                router.push(`/order/${tenant.slug}/checkout`);
              }}
            >
              {copy.cartContinue}
            </button>
          </div>
        </>
      ) : null}

      {editing && menu ? <ItemSheet key={editing.line.id} menu={menu} item={editing.item} editLine={editing.line}
          onChoicesSaved={(lineId) => (editFocusId.current = lineId)}
          onClose={() => {
            setEditing(null);
            window.requestAnimationFrame(() => document.getElementById(`edit-choices-${editFocusId.current}`)?.focus());
          }}
        /> : null}
      {activeItem && menu ? <ItemSheet key={activeItem.id} menu={menu} item={activeItem} onClose={() => setActiveItem(null)} /> : null}
    </div>
  );
}

/**
 * The server's quote for this cart (ADR-044), asked for a moment after the cart stops changing, when it
 * gives a promo or prices the cart differently from what the cart holds (#520). Only where checkout
 * prices on the server; otherwise null, and the cart shows its own prices and no promo, so it never
 * shows one the server would not apply. A quote for an older cart is dropped; one that only agrees with
 * the cart is not kept, so it changes nothing on screen.
 */
function useCartQuote(): { quote: OrderQuote | null; unitPrices: ReadonlyMap<string, number> } {
  const { tenant, cart, entry } = useOrder();
  const serviceMode = cart.serviceMode ?? tenant.serviceModes[0];
  const guestPayment = serviceMode ? tenant.guestPayment?.[serviceMode] : undefined;
  const priced = guestPayment === "counter" || guestPayment === "bill" || (guestPayment === "online" && Boolean(tenant.onlinePayment));
  const signature = cartSignature(serviceMode ?? null, cart.lines);
  const [quoted, setQuoted] = useState<{ signature: string; quote: OrderQuote; unitPrices: ReadonlyMap<string, number> } | null>(null);
  useEffect(() => {
    if (!priced || !serviceMode || !cart.lines.length) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      const result = await requestQuote(tenant.slug, serviceMode, cart.lines, { storeId: entry.storeId, tableId: entry.table?.id ?? null, modeId: entry.modeId ?? null });
      // A failed quote (a sold-out dish, below the minimum) is explained at checkout; the cart just shows no promo.
      if (!current || !result.ok) return;
      const quote = result.value;
      if (quote.discountTotal > 0 || quote.subtotal !== getCartTotal(cart.lines)) setQuoted({ signature, quote, unitPrices: unitPricesOf(cart.lines, quote) });
    }, 400);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature stands for the cart lines
  }, [priced, tenant.slug, serviceMode, signature, entry.storeId, entry.table?.id, entry.modeId]);
  return { quote: quoted && quoted.signature === signature ? quoted.quote : null, unitPrices: quoted?.unitPrices ?? NO_PRICES };
}

const NO_PRICES: ReadonlyMap<string, number> = new Map();

/** The server's price for one unit of each quoted line, by line id; a total that does not divide evenly is left out. */
function unitPricesOf(lines: readonly CartLine[], quote: OrderQuote): ReadonlyMap<string, number> {
  const totals = quote.lineTotals;
  if (!totals || totals.length !== lines.length) return NO_PRICES;
  return new Map(
    lines.flatMap((line, index) => {
      const unit = totals[index] / line.quantity;
      return Number.isSafeInteger(unit) ? [[line.id, unit] as const] : [];
    }),
  );
}

/**
 * What each cart line costs on screen. With a quote for these very lines, the server's totals. While the
 * next quote is on its way after "+" or "−", a line the last quote priced keeps that unit price, so the
 * old price never flashes back (#525 QA N1); a line it never saw shows the cart's own until its quote.
 */
function cartLineTotals(lines: readonly CartLine[], quote: OrderQuote | null, unitPrices: ReadonlyMap<string, number>) {
  if (quote?.lineTotals) return checkoutLineTotals(lines, { signature: "", totals: quote.lineTotals }, "");
  const own = lines.map(getCartLineTotal);
  const totals = lines.map((line, index) => {
    const unit = unitPrices.get(line.id);
    return unit === undefined ? own[index] : unit * line.quantity;
  });
  return { totals, changed: totals.some((value, index) => value !== own[index]) };
}
