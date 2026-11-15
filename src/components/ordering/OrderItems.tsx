"use client";

import { AlertCircle, ListChecks, MessageSquareText, PencilLine, Plus, ShoppingBag, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { dishQuantity, dishRoom, getCartLineTotal, getCartQuantity, noteTwin, selectionsOfLine } from "@/lib/ordering/cart";
import { firstShortfall } from "@/lib/ordering/customization-v2";
import { track } from "@/lib/telemetry/browser";
import { motionV2 } from "@/lib/motion";
import { getPairingSuggestions } from "@/lib/ordering/pairing";
import type { CartLine, MenuItem } from "@/types/ordering";
import { CartChoicesV2 } from "./CartChoicesV2";
import { CartOffer } from "./CartOffer";
import { ItemSheet } from "./ItemSheet";
import { NoteField } from "./NoteField";
import { AnimatedRupiah, prefersReducedMotion } from "./motion";
import { PairingRail, ServiceModeChip } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";
import { QuantityControl } from "./QuantityControl";
import { useMotionRouter } from "./RouteTransition";


/**
 * The order's lines on the one page where the guest orders (ORD2-22): change a quantity, a note or the choices of a line,
 * add another dish, switch dine in or takeaway, and see what goes well with the order. The prices on screen are the
 * ones the page's quote gives (`linePrices`); this component asks the server for nothing.
 */
export function OrderItems({ linePrices, priceNoticeShown }: { linePrices: { totals: readonly number[]; changed: boolean }; priceNoticeShown: boolean }) {
  const router = useMotionRouter();
  const { tenant, menu, cart, copy, entry, updateLineQuantity, updateLineNote } = useOrder();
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
  function closeNoteEdit(lineId: string, save: boolean, refocus = true) {
    if (!noteEdit) return;
    const targetId = save && noteEdit ? (noteTwin(cart.lines, lineId, noteEdit.text)?.id ?? lineId) : lineId;
    if (save) updateLineNote(lineId, noteEdit.text);
    setNoteEdit(null);
    // Closing by blur leaves focus where the guest put it (another line's button, say).
    if (refocus) window.requestAnimationFrame(() => document.getElementById(`note-edit-${targetId}`)?.focus());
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
  const total = linePrices.totals.reduce((sum, value) => sum + value, 0);
  const totals = { line_count: cart.lines.length, item_count: getCartQuantity(cart.lines), subtotal_rupiah: total };
  // The order as the guest found it when the page opened.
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
    <>
      <section className="cart-paper checkout-items-card" aria-labelledby="my-order-heading">
        <div className="cart-paper__heading">
          <ShoppingBag size={23} aria-hidden="true" />
          <h2 id="my-order-heading" tabIndex={-1}>{copy.myOrder}</h2>
          {entry.table ? <span className="service-chip table-chip cart-paper__table">{copy.tableLabel} {entry.table.code}</span> : null}
        </div>
            {linePrices.changed && !priceNoticeShown ? (
              <p className="checkout-alert checkout-alert--notice" role="status">
                <AlertCircle size={17} aria-hidden="true" />
                {copy.linePricesUpdated}
              </p>
            ) : null}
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
                    // A line whose price moved since it went into the cart, marked in the notice's colours (#389).
                    data-changed={linePrices.totals[index] !== undefined && linePrices.totals[index] !== getCartLineTotal(line) ? "true" : undefined}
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
                      <div
                        className="cart-line__note-editor"
                        // Focus leaving the editor saves the note; moving between its field and buttons does not.
                        onBlur={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) closeNoteEdit(line.id, true, false);
                        }}
                      >
                        <NoteField
                          id={`note-${line.id}`}
                          value={noteEdit.text}
                          onChange={(text) => setNoteEdit({ lineId: line.id, text })}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.stopPropagation();
                              closeNoteEdit(line.id, false);
                            }
                          }}
                          autoFocus
                        />
                        <div className="cart-line__note-actions">
                          <button
                            className="secondary-button"
                            type="button"
                            // Keep focus in the editor on press, so the blur does not save what Batal discards.
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => closeNoteEdit(line.id, false)}
                          >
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
            <button className="cart-add-more" type="button" onClick={() => router.push(menuHref)}>
              <Plus size={18} aria-hidden="true" />
              {copy.addMore}
            </button>
      </section>

      <section className="checkout-section checkout-mode" aria-label={copy.serviceModeLabel}>
        <span>{copy.serviceModeLabel}</span>
        <ServiceModeChip />
      </section>

      {menu ? <CartOffer onCustomize={openPairing} onShown={setOfferShown} /> : null}

      {menu && !offerShown ? <PairingRail menu={menu} suggestions={suggestions} onOpen={openPairing} headingId="cart-pairing-heading" /> : null}

      {editing && menu ? <ItemSheet key={editing.line.id} menu={menu} item={editing.item} editLine={editing.line}
          onChoicesSaved={(lineId) => (editFocusId.current = lineId)}
          onClose={() => {
            setEditing(null);
            window.requestAnimationFrame(() => document.getElementById(`edit-choices-${editFocusId.current}`)?.focus());
          }}
        /> : null}
      {activeItem && menu ? <ItemSheet key={activeItem.id} menu={menu} item={activeItem} onClose={() => setActiveItem(null)} /> : null}
    </>
  );
}
