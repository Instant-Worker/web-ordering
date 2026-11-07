"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Send, ShoppingBag, X } from "lucide-react";
import { formatIdr, getCartQuantity, getCartTotal } from "@/lib/ordering/cart";
import { sampleMatches } from "@/lib/ordering/kak-servi-sample";
import { choicesKey, hasRequiredChoice, isTooDeepForChat, pickedNames, startingPrice } from "@/lib/ordering/kak-servi-dish";
import { deepestLevel } from "@/lib/ordering/customization-v2";
import { motionDuration } from "@/lib/motion";
import { track } from "@/lib/telemetry/browser";
import type { CartLine, MenuItem, SelectedModifierOption } from "@/types/ordering";
import { ItemSheet } from "./ItemSheet";
import { useExit } from "./motion";
import { currentFocus, restoreFocus, trapTab } from "./focus-trap";
import { DishAddControl } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

const AVATAR = "/brand/kak-servi-terang.svg";

/** What the guest added from a sheet, kept so "Ubah" can find the line again even after the cart merged lines. */
type Added = { item: MenuItem; key: string };
type Message = { id: number; from: "kak" | "guest"; text: string; dishes?: MenuItem[]; added?: Added };

/** The floating button on the menu page; it opens the chat and gives focus back when the chat closes. */
export function KakServiButton({ onOpenInMenu }: { onOpenInMenu?: (item: MenuItem) => void }) {
  const { copy } = useOrder();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={buttonRef} className="kak-servi-fab" type="button" onClick={() => setOpen(true)}>
        <Image src={AVATAR} alt="" width={40} height={40} unoptimized />
        <span>{copy.kakServi.open}</span>
      </button>
      {open ? (
        <KakServiChat
          onClose={() => { setOpen(false); restoreFocus(buttonRef.current); }}
          onOpenInMenu={(item) => { setOpen(false); onOpenInMenu?.(item); }}
        />
      ) : null}
    </>
  );
}

/**
 * Chat sheet. It only adds, removes and sets quantities through the same cart as the menu; a dish with
 * required choices opens the item sheet, and checkout is the existing page (ROB-03, ADR-107).
 */
function KakServiChat({ onClose, onOpenInMenu }: { onClose: () => void; onOpenInMenu: (item: MenuItem) => void }) {
  const { tenant, menu, cart, copy } = useOrder();
  const text = copy.kakServi;
  const router = useMotionRouter();
  const { closing, close } = useExit(onClose, motionDuration.base);
  const [messages, setMessages] = useState<Message[]>([{ id: 0, from: "kak", text: text.greeting }]);
  const [draft, setDraft] = useState("");
  const [activeItem, setActiveItem] = useState<MenuItem | null>(null);
  const [editLine, setEditLine] = useState<CartLine | undefined>(undefined);
  // Set when the open sheet put something in the cart, so closing it afterwards is not counted as giving up.
  const addedRef = useRef(false);
  const sheetRef = useRef<HTMLElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  const quantity = getCartQuantity(cart.lines);
  const favorites = useMemo(
    () => menu.featuredMenuItemIds.map((id) => menu.menuItems.find((item) => item.id === id)).filter((item): item is MenuItem => Boolean(item?.available)),
    [menu],
  );

  useEffect(() => {
    const opener = currentFocus();
    sheetRef.current?.querySelector<HTMLElement>("input")?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      // The item sheet on top handles its own Escape and Tab.
      if (document.querySelector(".kak-servi ~ .sheet-backdrop")) return;
      if (event.key === "Escape") closeRef.current();
      trapTab(event, sheetRef.current);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      restoreFocus(opener);
    };
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [messages]);

  function openSheet(item: MenuItem, line?: CartLine) {
    addedRef.current = false;
    setEditLine(line);
    setActiveItem(item);
    track("order.kak_servi_sheet", { dish_id: item.id, action: "opened", levels: deepestLevel(item.modifierGroups) });
  }

  function closeSheet() {
    if (activeItem && !addedRef.current && !editLine) track("order.kak_servi_sheet", { dish_id: activeItem.id, action: "closed", levels: deepestLevel(activeItem.modifierGroups) });
    setActiveItem(null);
    setEditLine(undefined);
  }

  function added(item: MenuItem, selected: SelectedModifierOption[], unitPriceRupiah: number, quantityAdded: number) {
    addedRef.current = true;
    if (!editLine) track("order.kak_servi_sheet", { dish_id: item.id, action: "added", levels: deepestLevel(item.modifierGroups) });
    const summary = [item.name, ...pickedNames(selected), formatIdr(unitPriceRupiah * quantityAdded)].join(" · ");
    setMessages((current) => [...current, { id: current.length, from: "kak", text: text.addedSummary(summary), added: { item, key: choicesKey(selected) } }]);
  }

  // "Ubah" opens the line the sheet made; the key finds it again if the cart merged or reordered lines since.
  function changeChoices({ item, key }: Added) {
    const line = [...cart.lines].reverse().find((candidate) => candidate.menuItemId === item.id && choicesKey(candidate.selectedModifierOptions) === key);
    // A line the guest removed since is gone: open a fresh sheet rather than do nothing.
    openSheet(item, line);
  }

  function reply(guestText: string, dishes: MenuItem[], kakText: string) {
    setMessages((current) => [
      ...current,
      { id: current.length, from: "guest", text: guestText },
      { id: current.length + 1, from: "kak", text: kakText, dishes },
    ]);
  }

  function send(event: FormEvent) {
    event.preventDefault();
    const typed = draft.trim();
    if (!typed) return;
    setDraft("");
    const dishes = sampleMatches(menu, typed);
    reply(typed, dishes, dishes.length ? text.found : text.none);
  }

  return (
    <div className={closing ? "sheet-backdrop kak-servi-backdrop sheet-backdrop--closing" : "sheet-backdrop kak-servi-backdrop"}>
      <section ref={sheetRef} className={closing ? "kak-servi item-sheet--closing" : "kak-servi"} role="dialog" aria-modal="true" aria-hidden={activeItem ? true : undefined} aria-labelledby="kak-servi-title">
        <header className="kak-servi__header">
          <button className="icon-button" type="button" onClick={close} aria-label={text.back}>
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
          <Image src={AVATAR} alt="" width={36} height={36} unoptimized />
          <div>
            <h2 id="kak-servi-title">{text.title}</h2>
            <small>{text.badge}</small>
          </div>
          <button className="icon-button" type="button" onClick={close} aria-label={text.close}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        <p className="kak-servi__sample">{text.sample}</p>

        <div ref={logRef} className="kak-servi__log" role="log" aria-live="polite" aria-label={text.messages}>
          {messages.map((message) => (
            <div key={message.id} className={`kak-servi__message kak-servi__message--${message.from}`}>
              <p>{message.text}</p>
              {message.dishes?.map((dish) => (
                <DishCard key={dish.id} dish={dish} onCustomize={(item) => openSheet(item)} onOpenInMenu={onOpenInMenu} />
              ))}
              {message.added ? (
                <div className="kak-servi__actions">
                  <button type="button" onClick={() => changeChoices(message.added!)} aria-label={text.changeFor(message.added.item.name)}>
                    {text.change}
                  </button>
                  <button type="button" onClick={() => openSheet(message.added!.item)} aria-label={text.anotherFor(message.added.item.name)}>
                    {text.another}
                  </button>
                </div>
              ) : null}
            </div>
          ))}
        </div>

        <div className="kak-servi__chips">
          {favorites.length ? (
            <button type="button" onClick={() => reply(text.favorites, favorites.slice(0, 3), text.favoritesReply)}>{text.favorites}</button>
          ) : null}
        </div>

        <section className="kak-servi__cart" aria-label={text.cart}>
          <span>
            <ShoppingBag size={18} aria-hidden="true" />
            {quantity ? `${copy.cartItems(quantity)} · ${formatIdr(getCartTotal(cart.lines))}` : text.cartEmpty}
          </span>
          <button className="primary-button" type="button" disabled={!quantity} onClick={() => router.push(`/order/${tenant.slug}/checkout`)}>
            {text.checkout}
          </button>
        </section>

        <form className="kak-servi__form" onSubmit={send}>
          <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={text.placeholder} aria-label={text.placeholder} maxLength={120} autoComplete="off" enterKeyHint="send" />
          <button className="icon-button" type="submit" aria-label={text.send} disabled={!draft.trim()}>
            <Send size={19} aria-hidden="true" />
          </button>
        </form>
      </section>
      {activeItem ? (
        <ItemSheet
          key={`${activeItem.id}:${editLine?.id ?? "new"}`}
          menu={menu}
          item={activeItem}
          editLine={editLine}
          markStoreDefaults
          onAdded={({ selected, unitPriceRupiah, quantity: quantityAdded }) => added(activeItem, selected, unitPriceRupiah, quantityAdded)}
          onClose={closeSheet}
        />
      ) : null}
    </div>
  );
}

/** A dish in the conversation: its price (a floor when choices can raise it), and the control that suits it. */
function DishCard({ dish, onCustomize, onOpenInMenu }: { dish: MenuItem; onCustomize: (item: MenuItem) => void; onOpenInMenu: (item: MenuItem) => void }) {
  const { menu, copy } = useOrder();
  const text = copy.kakServi;
  const { priceRupiah, from } = startingPrice(dish);
  const price = formatIdr(priceRupiah);
  const deep = isTooDeepForChat(dish);
  return (
    <article className="kak-servi__dish">
      <span>
        <strong>{dish.name}</strong>
        <small>{from ? text.startingFrom(price) : price}</small>
        {deep ? <small>{text.openInMenuNote}</small> : hasRequiredChoice(dish) ? <small>{text.needsChoices}</small> : null}
      </span>
      {deep ? (
        <button type="button" className="kak-servi__menu-link" onClick={() => onOpenInMenu(dish)} aria-label={`${text.openInMenu}: ${dish.name}`}>
          {text.openInMenu}
        </button>
      ) : (
        <DishAddControl menu={menu} menuItem={dish} onCustomize={onCustomize} />
      )}
    </article>
  );
}
