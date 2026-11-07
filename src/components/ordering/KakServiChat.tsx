"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Send, ShoppingBag, X } from "lucide-react";
import { formatIdr, getCartQuantity, getCartTotal } from "@/lib/ordering/cart";
import { sampleMatches } from "@/lib/ordering/kak-servi-sample";
import { motionDuration } from "@/lib/motion";
import type { MenuItem } from "@/types/ordering";
import { ItemSheet } from "./ItemSheet";
import { useExit } from "./motion";
import { currentFocus, restoreFocus, trapTab } from "./focus-trap";
import { DishAddControl } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";

const AVATAR = "/brand/kak-servi-terang.svg";

type Message = { id: number; from: "kak" | "guest"; text: string; dishes?: MenuItem[] };

/** The floating button on the menu page; it opens the chat and gives focus back when the chat closes. */
export function KakServiButton() {
  const { copy } = useOrder();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={buttonRef} className="kak-servi-fab" type="button" onClick={() => setOpen(true)}>
        <Image src={AVATAR} alt="" width={40} height={40} unoptimized />
        <span>{copy.kakServi.open}</span>
      </button>
      {open ? <KakServiChat onClose={() => { setOpen(false); restoreFocus(buttonRef.current); }} /> : null}
    </>
  );
}

/**
 * Chat sheet. It only adds, removes and sets quantities through the same cart as the menu; a dish with
 * required choices opens the item sheet, and checkout is the existing page (ROB-03, ADR-107).
 */
function KakServiChat({ onClose }: { onClose: () => void }) {
  const { tenant, menu, cart, copy } = useOrder();
  const text = copy.kakServi;
  const router = useMotionRouter();
  const { closing, close } = useExit(onClose, motionDuration.base);
  const [messages, setMessages] = useState<Message[]>([{ id: 0, from: "kak", text: text.greeting }]);
  const [draft, setDraft] = useState("");
  const [activeItem, setActiveItem] = useState<MenuItem | null>(null);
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
                <article key={dish.id} className="kak-servi__dish">
                  <span>
                    <strong>{dish.name}</strong>
                    <small>{formatIdr(dish.priceRupiah)}</small>
                  </span>
                  <DishAddControl menu={menu} menuItem={dish} onCustomize={setActiveItem} />
                </article>
              ))}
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
      {activeItem ? <ItemSheet key={activeItem.id} menu={menu} item={activeItem} onClose={() => setActiveItem(null)} /> : null}
    </div>
  );
}
