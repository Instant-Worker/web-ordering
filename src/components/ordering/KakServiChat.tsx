"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { ArrowDown, ArrowLeft, BellRing, Send, ShoppingBag, X } from "lucide-react";
import { exceedsMaxQty, findPlainLine, formatIdr, getCartLineUnitPrice, getCartQuantity, getCartTotal } from "@/lib/ordering/cart";
import { sendTableRequest } from "@/lib/ordering/table-service";
import { answerHeadcount, askOffer, declinesMore, offerLines, settleArm, shownKey, logOfferEvent, NO_OFFERS_YET, OFFERS_PER_CONVERSATION, offerReason, type ChatOfferWay, type OfferAction, type OfferState, type ServerOffer } from "@/lib/ordering/kak-servi-offer";
import { chatQtyLimit, planChatQuantity } from "@/lib/ordering/kak-servi-qty";
import { sampleMatches } from "@/lib/ordering/kak-servi-sample";
import { askKakServi, type KakServiAnswer, type KakServiReply } from "@/lib/ordering/kak-servi-chat";
import { choicesKey, hasRequiredChoice, isTooDeepForChat, pickedNames, startingPrice, type SheetStart } from "@/lib/ordering/kak-servi-dish";
import { deepestLevel } from "@/lib/ordering/customization-v2";
import { motionDuration, motionV2, prefersReducedMotion, replyReveal } from "@/lib/motion";
import { DEFAULT_AVATAR, type KakServiPersona } from "@/lib/ordering/kak-servi-persona";
import { track } from "@/lib/telemetry/browser";
import type { CartLine, MenuItem, SelectedModifierOption } from "@/types/ordering";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { ItemSheet } from "./ItemSheet";
import { EasyPanel, readEasyPreference, writeEasyPreference } from "./KakServiEasy";
import { useExit } from "./motion";
import { quickChipItems } from "@/lib/ordering/quick-chips";
import { markKakServiChat } from "@/lib/ordering/offer-memory";
import { Dialog } from "@/components/ui/Dialog";
import { DishAddControl } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { useMotionRouter } from "./RouteTransition";
import { useCanCallStaff } from "./TableService";

const avatarOf = (persona: KakServiPersona) => persona.avatarUrl ?? DEFAULT_AVATAR;

/** What the guest added from a sheet, kept so "Ubah" can find the line again even after the cart merged lines. */
type Added = { item: MenuItem; key: string };
/** A card in the chat. `dish` is absent for the threshold nudge and the headcount question; `action` is set for the ways that change a cart line or ask (ROB-05c to 05e). */
type Offer = { offerId: string; way: ChatOfferWay; priceRupiah: number; dish?: MenuItem; action?: OfferAction };
type Message = { id: number; from: "kak" | "guest"; text: string; dishes?: MenuItem[]; starts?: (SheetStart | undefined)[]; added?: Added; offer?: Offer; tone?: "ok" | "error"; reveal?: boolean; fade?: boolean };

/** px from the end of the chat within which the guest still counts as following the newest text. */
const FOLLOW_SLACK_PX = 24;

/** The floating button on the menu page; it opens the chat and gives focus back when the chat closes. */
export function KakServiButton({ persona, onOpenInMenu, split = false }: { persona: KakServiPersona; onOpenInMenu?: (item: MenuItem) => void; split?: boolean }) {
  const { copy, tenant } = useOrder();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Under a random split the guest's arm is settled before the chat can open; control and a failed lookup show no button (ROB-06a).
  const [armed, setArmed] = useState(!split);
  useEffect(() => {
    if (!split) return;
    let live = true;
    void settleArm(tenant.slug).then((arm) => live && setArmed(arm !== null && arm !== "control"));
    return () => {
      live = false;
    };
  }, [split, tenant.slug]);
  // A link from WhatsApp (?chat=1) opens the chat at once.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("chat") !== "1") return;
    const frame = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  if (!armed) return null;
  return (
    <>
      <button ref={buttonRef} className="kak-servi-fab" type="button" onClick={() => setOpen(true)}>
        <Image src={avatarOf(persona)} alt="" width={40} height={40} unoptimized />
        <span>{copy.kakServi.open(persona.name)}</span>
      </button>
      {open ? (
        <KakServiChat
          persona={persona}
          returnFocus={buttonRef}
          onClose={() => setOpen(false)}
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
function KakServiChat({ persona, returnFocus, onClose, onOpenInMenu }: { persona: KakServiPersona; returnFocus: RefObject<HTMLElement | null>; onClose: () => void; onOpenInMenu: (item: MenuItem) => void }) {
  const { tenant, menu, entry, cart, copy, locale, addCartLine, updateLineQuantity, updateLineNote, updateLineChoices, removeLine } = useOrder();
  const text = copy.kakServi;
  // Staff can be called only from a table, where they know where to walk (owner, 7 Nov 2026), and only where the branch's call-waiter switch is on.
  const canCallStaff = useCanCallStaff();
  const router = useMotionRouter();
  const { closing, close } = useExit(onClose, motionDuration.base);
  const [messages, setMessages] = useState<Message[]>([{ id: 0, from: "kak", text: text.greeting }]);
  const [draft, setDraft] = useState("");
  const [offers, setOffers] = useState<OfferState>(NO_OFFERS_YET);
  // The offer state as the last answer needs it, and whether a request for an offer is in flight (one at a time).
  const offersRef = useRef(offers);
  const askingRef = useRef(false);
  // The dish whose add now waits for the cart to settle before the server is asked, and the ask itself (kept in a ref so the effect always runs the latest).
  const [askFor, setAskFor] = useState<{ item: MenuItem } | null>(null);
  const requestOfferRef = useRef<(item: MenuItem) => Promise<void>>(async () => undefined);
  // The question "Untuk berapa orang?" was shown in this chat; it is asked once and is not counted in the cap of two.
  const questionRef = useRef(false);
  // Offers already logged as accepted, so a guest who changes the quantity logs it once.
  const acceptedRef = useRef(new Set<string>());
  const [calling, setCalling] = useState(false);
  // Easy mode (#1110): large type, a list to tap instead of typing, no offer cards. The guest turns it on; it is never the default.
  const [easy, setEasy] = useState(readEasyPreference);
  // The offer card that is leaving: it fades out first, then the chat says its one line.
  const [leavingIds, setLeavingIds] = useState<number[]>([]);
  // One timer per leaving card, all cleared when the chat closes.
  const leaveTimers = useRef(new Set<number>());
  useEffect(() => {
    const timers = leaveTimers.current;
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, []);
  // True while a message waits for the server, and after the model was unavailable (the chat then searches the menu by name).
  const [busy, setBusy] = useState(false);
  // Replies still appearing word by word hold back their cards. The guest following the newest text is carried down smoothly; one who scrolled up is left alone and offered "Ke bawah".
  const [doneIds, setDoneIds] = useState<number[]>([]);
  const [away, setAway] = useState(false);
  const followRef = useRef(true);
  const lastTopRef = useRef(0);
  const [offline, setOffline] = useState(false);
  const [activeItem, setActiveItem] = useState<MenuItem | null>(null);
  const [editLine, setEditLine] = useState<CartLine | undefined>(undefined);
  // What the guest wrote for the dish whose sheet is open (#1106): its quantity and options.
  const [start, setStart] = useState<SheetStart | undefined>(undefined);
  // Set when the open sheet put something in the cart, so closing it afterwards is not counted as giving up.
  const addedRef = useRef(false);
  // The chat row whose "Ubah" opened the sheet; saving replaces that row, so a cart line has one row to change.
  const editingRowRef = useRef<number | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // The cart as it is when the answer arrives, not as it was when the guest sent the message.
  const cartRef = useRef({ lines: cart.lines, addCartLine, updateLineQuantity, updateLineNote, removeLine });
  useEffect(() => {
    cartRef.current = { lines: cart.lines, addCartLine, updateLineQuantity, updateLineNote, removeLine };
    offersRef.current = offers;
  });

  // An offer whose dish is now in the cart was accepted, whether the guest used the card's button or its sheet.
  useEffect(() => {
    for (const message of messages) {
      const offer = message.offer;
      if (offer?.dish && !offer.action && !acceptedRef.current.has(offer.offerId) && cart.lines.some((line) => line.menuItemId === offer.dish!.id)) {
        acceptedRef.current.add(offer.offerId);
        logOfferEvent(tenant.slug, offer.offerId, "accepted");
      }
    }
  }, [cart.lines, messages, tenant.slug]);
  const quantity = getCartQuantity(cart.lines);
  const quickChips = useMemo(() => quickChipItems(menu), [menu]);
  // Anything added while the chat is open came through it; the order then carries a label for staff (ROB-10).
  const quantityBefore = useRef(quantity);
  useEffect(() => {
    if (quantity > quantityBefore.current) markKakServiChat(tenant.slug);
    quantityBefore.current = quantity;
  }, [quantity, tenant.slug]);
  const favorites = useMemo(
    () => menu.featuredMenuItemIds.map((id) => menu.menuItems.find((item) => item.id === id)).filter((item): item is MenuItem => Boolean(item?.available)),
    [menu],
  );

  // Sending disables "Kirim", adding a dish removes the card button that opened the sheet, and a one-tap «Tambah» swaps the card's button for a stepper (#1113): focus falls to BODY.
  // Give it back to the input only then (or when it is still on the form) and only with the option sheet closed, so a guest who moved on is not pulled back and no keyboard opens unasked.
  function restoreFocusAfterCartChange() {
    if (busy || activeItem) return;
    const active = document.activeElement;
    if (!active || active === document.body || active.closest(".kak-servi__form")) inputRef.current?.focus();
  }
  // The helper only reads current state; busy, the option sheet and the cart count are the changes that move focus.
  useEffect(restoreFocusAfterCartChange, [busy, activeItem, quantity]);

  useEffect(() => {
    const log = logRef.current;
    if (log && followRef.current) log.scrollTo({ top: log.scrollHeight, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [messages, doneIds, busy]);

  // Only a move up stops the following; the smooth scroll itself only ever moves down.
  function onLogScroll() {
    const log = logRef.current;
    if (!log) return;
    const nearEnd = log.scrollHeight - log.scrollTop - log.clientHeight < FOLLOW_SLACK_PX;
    if (nearEnd) {
      followRef.current = true;
      setAway(false);
    } else if (log.scrollTop < lastTopRef.current - 1) {
      followRef.current = false;
      setAway(true);
    }
    lastTopRef.current = log.scrollTop;
  }

  function scrollToEnd() {
    const log = logRef.current;
    followRef.current = true;
    setAway(false);
    log?.scrollTo({ top: log.scrollHeight, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    log?.focus({ preventScroll: true });
  }

  function finishReveal(id: number) {
    setDoneIds((current) => (current.includes(id) ? current : [...current, id]));
  }
  const revealing = (message: Message) => Boolean(message.reveal) && !doneIds.includes(message.id);

  function openSheet(item: MenuItem, line?: CartLine, rowId: number | null = null, written?: SheetStart) {
    addedRef.current = false;
    editingRowRef.current = rowId;
    setEditLine(line);
    setStart(written);
    setActiveItem(item);
    track("order.kak_servi_sheet", { dish_id: item.id, action: "opened", levels: deepestLevel(item.modifierGroups) });
  }

  function closeSheet() {
    if (activeItem && !addedRef.current && !editLine) track("order.kak_servi_sheet", { dish_id: activeItem.id, action: "closed", levels: deepestLevel(activeItem.modifierGroups) });
    setActiveItem(null);
    setEditLine(undefined);
    setStart(undefined);
  }

  function added(item: MenuItem, selected: SelectedModifierOption[], unitPriceRupiah: number, quantityAdded: number) {
    addedRef.current = true;
    if (!editLine) track("order.kak_servi_sheet", { dish_id: item.id, action: "added", levels: deepestLevel(item.modifierGroups) });
    if (easy && !editLine) track("order.kak_servi_easy", { action: "added" });
    const summary = [item.name, ...pickedNames(selected), formatIdr(unitPriceRupiah * quantityAdded)].join(" · ");
    const key = choicesKey(selected);
    const editedRow = editingRowRef.current;
    editingRowRef.current = null;
    setMessages((current) => {
      const row: Message = { id: current.length, from: "kak", text: text.addedSummary(summary), added: { item, key } };
      // A row that points at the same cart line (the one just edited, or one the cart merged into this line) stops offering "Ubah".
      const older = current.map((message) =>
        message.id === editedRow ? { ...message, text: row.text, added: row.added } : message.added?.item.id === item.id && message.added.key === key ? { ...message, added: undefined } : message,
      );
      return editedRow === null ? [...older, row] : older;
    });
    if (!easy && editedRow === null) setAskFor({ item });
  }

  // The server picks the offer from the database and logs it as shown; the chat only places it. An answer the page cannot show as the server priced it is dropped.
  async function requestOffer(item: MenuItem) {
    const state = offersRef.current;
    if (easy || askingRef.current || state.stopped || (state.shown.length >= OFFERS_PER_CONVERSATION && questionRef.current)) return;
    askingRef.current = true;
    const lines = cartRef.current.lines;
    const cartDishIds = [...new Set([...lines.map((line) => line.menuItemId), item.id])];
    const answer: ServerOffer | null = await askOffer(tenant.slug, { channel: cart.serviceMode === "DINE_IN" ? "dine_in" : "takeaway", cartDishIds, cartLines: offerLines(lines), state, lang: locale });
    askingRef.current = false;
    // The guest may have said "tidak" while the answer was on its way.
    const offer = answer && !offersRef.current.stopped ? readOffer(answer) : null;
    if (!answer || !offer) return;
    noteShown(answer);
    setMessages((current) => [...current, { id: current.length, from: "kak", text: answer.text, offer, reveal: !prefersReducedMotion(), fade: prefersReducedMotion() }]);
  }

  // The server is asked after the render that holds the new cart line, so it reads the lines and quantities as they are.
  useEffect(() => {
    requestOfferRef.current = requestOffer;
  });
  useEffect(() => {
    if (askFor) void requestOfferRef.current(askFor.item);
  }, [askFor]);

  // What the server answered, checked against this page's menu and cart; null when the page could not show it as the server priced it.
  function readOffer(answer: ServerOffer): Offer | null {
    const action = answer.action;
    const dish = answer.dishId ? menu.menuItems.find((candidate) => candidate.id === answer.dishId) : undefined;
    const base = { offerId: answer.offerId, way: answer.way, priceRupiah: answer.priceRupiah, ...(action ? { action } : {}) };
    if (!action) return dish?.available && !(dish.modifierGroups.length === 0 && dish.priceRupiah !== answer.priceRupiah) ? { ...base, dish } : null;
    if (action.kind === "nudge" || action.kind === "question") return base;
    const lines = cartRef.current.lines.filter((line) => line.menuItemId === dish?.id);
    if (!dish?.available) return null;
    if (action.kind === "bundle") {
      // The package is added with one press, so it has no choices; every part is a plain line here, and the saving must be the one the server priced.
      const parts = action.componentDishIds.map((id) => menu.menuItems.find((candidate) => candidate.id === id));
      const held = action.componentDishIds.every((id) => findPlainLine(cartRef.current.lines, id));
      return dish.modifierGroups.length === 0 && held && parts.every(Boolean) && parts.reduce((sum, part) => sum + part!.priceRupiah, 0) - dish.priceRupiah === answer.priceRupiah ? { ...base, dish } : null;
    }
    if (action.kind === "portion") {
      const line = lines.at(-1);
      return line && getCartLineUnitPrice(line) * action.addQuantity === answer.priceRupiah ? { ...base, dish } : null;
    }
    const group = dish.modifierGroups.find((candidate) => candidate.id === action.groupId);
    const from = group?.modifierOptions.find((option) => option.id === action.fromOptionId);
    const to = group?.modifierOptions.find((option) => option.id === action.optionId);
    const held = lines.some((line) => line.selectedModifierOptions.some((o) => o.modifierGroupId === action.groupId && o.modifierOptionId === action.fromOptionId));
    return held && from && to && to.priceDeltaRupiah - from.priceDeltaRupiah === answer.priceRupiah ? { ...base, dish } : null;
  }

  // The cap of two counts the dish, or the way for a card with no dish; the question is apart.
  function noteShown(answer: ServerOffer) {
    if (answer.action?.kind === "question") {
      questionRef.current = true;
      return;
    }
    setOffers((current) => ({ ...current, shown: [...current.shown, shownKey(answer.way, answer.dishId)] }));
  }

  // The guest pressed the card's button: only now does the cart change, and the choice is logged as accepted.
  function takeOffer(messageId: number, offer: Offer) {
    const action = offer.action;
    const lines = cartRef.current.lines.filter((line) => line.menuItemId === offer.dish?.id);
    if (!offer.dish || leavingIds.includes(messageId) || !action) return;
    if (action.kind === "bundle") {
      // One portion of each part becomes one package. A part that is no longer a plain line stops the swap before anything changes.
      const parts = action.componentDishIds.map((id) => findPlainLine(cartRef.current.lines, id));
      if (!parts.every(Boolean)) return;
      const pack = { tenantId: tenant.id, menuSnapshotId: menu.id, menuItemId: offer.dish.id, menuItemName: offer.dish.name, basePriceRupiah: offer.dish.priceRupiah, quantity: 1, selectedModifierOptions: [], note: "" };
      // The store's maximum per dish (#216) can refuse the package: the add then tells the guest why, and no part is taken out.
      const refused = exceedsMaxQty(cartRef.current.lines, pack, entry.maxQtyPerItem);
      cartRef.current.addCartLine(pack);
      if (refused) return;
      for (const part of parts) {
        if (part!.quantity > 1) cartRef.current.updateLineQuantity(part!.id, part!.quantity - 1);
        else cartRef.current.removeLine(part!.id);
      }
    } else if (action.kind === "portion") {
      const line = lines.at(-1);
      if (!line) return;
      cartRef.current.updateLineQuantity(line.id, line.quantity + action.addQuantity);
    } else if (action.kind === "upsize") {
      const group = offer.dish.modifierGroups.find((candidate) => candidate.id === action.groupId);
      const to = group?.modifierOptions.find((option) => option.id === action.optionId);
      const line = lines.find((candidate) => candidate.selectedModifierOptions.some((o) => o.modifierOptionId === action.fromOptionId));
      if (!group || !to || !line) return;
      // The step up replaces the step the line holds, and drops the choices that sat under the old one.
      const kept = line.selectedModifierOptions.filter((o) => o.modifierOptionId !== action.fromOptionId && !o.parentOptionIds?.includes(action.fromOptionId));
      updateLineChoices(line.id, [...kept, { modifierGroupId: group.id, modifierGroupName: group.name, modifierOptionId: to.id, modifierOptionName: to.name, priceDeltaRupiah: to.priceDeltaRupiah }]);
    } else return;
    logOfferEvent(tenant.slug, offer.offerId, "accepted");
    leaveWith(messageId, text.offerDoneReply);
  }

  // The guest chose a number of people (5 stands for 5 or more), or skipped. The server answers with the portions the cart lacks, if any; nothing is added until the guest agrees.
  async function answerQuestion(messageId: number, offer: Offer, people: number | null) {
    if (leavingIds.includes(messageId)) return;
    setLeavingIds((current) => [...current, messageId]);
    if (people === null) logOfferEvent(tenant.slug, offer.offerId, "declined");
    const lines = cartRef.current.lines;
    const [follow] = await Promise.all([
      people === null
        ? Promise.resolve(null)
        : answerHeadcount(tenant.slug, { offerId: offer.offerId, people, channel: cart.serviceMode === "DINE_IN" ? "dine_in" : "takeaway", cartDishIds: [...new Set(lines.map((line) => line.menuItemId))], cartLines: offerLines(lines), state: offersRef.current, lang: locale }),
      new Promise((resolve) => window.setTimeout(resolve, prefersReducedMotion() ? 0 : motionDuration.base)),
    ]);
    const next = follow && !offersRef.current.stopped ? readOffer(follow) : null;
    if (follow && next) noteShown(follow);
    setLeavingIds((current) => current.filter((id) => id !== messageId));
    setMessages((current) => {
      const rows: Omit<Message, "id">[] = [
        ...(people === null ? [] : [{ from: "guest" as const, text: text.headcountPeople(people) }]),
        next && follow ? { from: "kak", text: follow.text, offer: next, reveal: !prefersReducedMotion(), fade: prefersReducedMotion() } : { from: "kak", text: people === null ? text.offerNoReply : text.headcountThanks },
      ];
      return [...current.map((message) => (message.id === messageId ? { ...message, offer: undefined } : message)), ...rows.map((row, index) => ({ ...row, id: current.length + index }))];
    });
  }

  // The card fades out, then the chat says one line.
  function leaveWith(messageId: number, line: string) {
    setLeavingIds((current) => [...current, messageId]);
    const timer = window.setTimeout(() => {
      leaveTimers.current.delete(timer);
      setLeavingIds((current) => current.filter((id) => id !== messageId));
      setMessages((current) => [...current.map((message) => (message.id === messageId ? { ...message, offer: undefined } : message)), { id: current.length, from: "kak", text: line }]);
    }, prefersReducedMotion() ? 0 : motionDuration.base);
    leaveTimers.current.add(timer);
  }

  // "Tidak pas" also stops this way for the rest of the session.
  function answerOffer(messageId: number, offer: Offer, action: "declined" | "not_fit") {
    if (leavingIds.includes(messageId)) return;
    logOfferEvent(tenant.slug, offer.offerId, action);
    setOffers((current) => ({ ...current, stopped: action === "declined" ? true : current.stopped, notFit: action === "not_fit" ? [...current.notFit, offer.way] : current.notFit }));
    leaveWith(messageId, action === "declined" ? text.offerNoReply : text.offerNotFitReply);
  }

  async function callStaff() {
    if (calling) return;
    setCalling(true);
    const result = await sendTableRequest(tenant.slug, "call_waiter", messages.findLast((message) => message.from === "guest")?.text);
    setCalling(false);
    if (easy && result.ok) track("order.kak_servi_easy", { action: "staff_called" });
    setMessages((current) => [...current, { id: current.length, from: "kak", text: result.ok ? text.callStaffSent : text.callStaffFailed, tone: result.ok ? "ok" : "error" }]);
  }

  // "Ubah" opens the line the sheet made; the key finds it again if the cart merged or reordered lines since.
  function changeChoices(rowId: number, { item, key }: Added) {
    const line = [...cart.lines].reverse().find((candidate) => candidate.menuItemId === item.id && choicesKey(candidate.selectedModifierOptions) === key);
    // A line the guest removed since is gone: open a fresh sheet rather than do nothing.
    openSheet(item, line, rowId);
  }

  function toggleEasy() {
    const next = !easy;
    setEasy(next);
    writeEasyPreference(next);
    track("order.kak_servi_easy", { action: next ? "on" : "off" });
  }

  function reply(guestText: string, dishes: MenuItem[], kakText: string) {
    setMessages((current) => [
      ...current,
      { id: current.length, from: "guest", text: guestText },
      { id: current.length + 1, from: "kak", text: kakText, dishes },
    ]);
  }

  // The model's answer applied to the one cart. The server named each dish and price from the database menu; a dish the
  // page's menu no longer shows at that price is not added (the page is older than the menu), and a dish with choices
  // becomes a card that opens the customization sheet, so nothing is picked for the guest.
  function apply(answer: Extract<KakServiAnswer, { kind: "reply" }>): { done: string[]; pick: { item: MenuItem; start: SheetStart }[]; stale: boolean; notInCart: string[]; several: string[]; over: { name: string; max: number }[]; confirm: string[] } {
    const over: { name: string; max: number }[] = [];
    const confirm: string[] = [];
    const done: string[] = [];
    const pick: { item: MenuItem; start: SheetStart }[] = [];
    const notInCart: string[] = [];
    const several: string[] = [];
    let stale = false;
    for (const action of answer.actions) {
      if (action.type === "remove") {
        // The server named the dish; the cart is here. One line goes; none, or several lines with different choices, is said and left alone.
        const lines = cartRef.current.lines.filter((line) => line.menuItemId === action.dishId);
        if (lines.length === 0) notInCart.push(action.name);
        else if (lines.length > 1) several.push(action.name);
        else {
          cartRef.current.removeLine(lines[0]!.id);
          done.push(text.removedSummary(action.name));
        }
        continue;
      }
      const item = menu.menuItems.find((candidate) => candidate.id === action.dishId);
      if (!item?.available) { stale = true; continue; }
      // The store's maximum counts the dish across its lines. Over it the cart stays as it is and the reply says so; a big number is
      // never added by the chat itself: the card opens with it and the guest confirms (#1408).
      const plain0 = action.type === "set" ? cartRef.current.lines.filter((line) => line.menuItemId === item.id && !line.selectedModifierOptions.length) : [];
      const plan = planChatQuantity(cartRef.current.lines, item.id, action.qty, entry.maxQtyPerItem, plain0.length === 1 ? plain0[0]!.id : undefined);
      if (plan === "over") { over.push({ name: item.name, max: chatQtyLimit(entry.maxQtyPerItem) }); continue; }
      if (plan === "confirm") { pick.push({ item, start: { quantity: action.qty, options: action.type === "choose" ? action.options : [], ...(action.note ? { note: action.note } : {}) } }); confirm.push(item.name); continue; }
      if (action.type === "choose") { pick.push({ item, start: { quantity: action.qty, options: action.options, ...(action.note ? { note: action.note } : {}) } }); continue; }
      if (item.modifierGroups.length > 0) { pick.push({ item, start: { quantity: action.qty, options: [], ...(action.note ? { note: action.note } : {}) } }); continue; }
      if (action.unitPriceRupiah !== item.priceRupiah) { stale = true; continue; }
      const now = cartRef.current;
      // The guest's own words ride along only where the store lets guests write notes (the server would refuse them otherwise).
      const note = entry.itemNotes !== false ? action.note ?? "" : "";
      // "Set" makes the dish's plain line this many: the line with the same note, else the one with none (it takes a new note), else the dish's only plain line whatever its note, so the quantity the guest says is the quantity in the cart.
      const plainOf = (match: (line: { note: string }) => boolean) => now.lines.filter((line) => line.menuItemId === item.id && !line.selectedModifierOptions.length && match(line));
      const only = (found: { id: string; note: string }[]) => (found.length === 1 ? found[0] : undefined);
      const plain = action.type === "set" ? plainOf((line) => line.note === note)[0] ?? plainOf((line) => !line.note)[0] ?? only(plainOf(() => true)) : undefined;
      if (plain) {
        // Quantity first: a new note can merge the line into a twin, which would leave no line to set. No note leaves the line's own words alone.
        now.updateLineQuantity(plain.id, action.qty);
        if (note && plain.note !== note) now.updateLineNote(plain.id, note);
      }
      else now.addCartLine({ tenantId: tenant.id, menuSnapshotId: menu.id, menuItemId: item.id, menuItemName: item.name, basePriceRupiah: item.priceRupiah, quantity: action.qty, selectedModifierOptions: [], note });
      done.push(action.type === "set" ? text.setSummary(item.name, action.qty) : text.addedSummary(`${action.qty}× ${item.name} · ${formatIdr(action.unitPriceRupiah * action.qty)}`));
    }
    return { done, pick, stale, notInCart, several, over, confirm };
  }

  function answerText(answer: Extract<KakServiAnswer, { kind: "reply" }>, applied: ReturnType<typeof apply>): string {
    const staffHint = canCallStaff ? text.replyStaffTable : text.replyStaff;
    const fixed: Partial<Record<KakServiReply, string>> = {
      staff: staffHint,
      allergy: text.replyAllergy,
      price: text.replyPrice,
      off_topic: text.replyOffTopic,
      greeting: text.greeting,
      other_language: text.replyOtherLanguage,
      unclear: text.replyUnclear,
      advice: text.replyAdvice,
      restricted: text.replyRestricted,
      internal: text.replyInternal,
      secret: text.replySecret,
      stay: text.replyStay,
      abuse: text.replyAbuse,
      emergency: `${text.replyEmergency} ${staffHint}`,
      threat: `${text.replyThreat} ${staffHint}`,
      self_harm: text.replySelfHarm,
      complaint: `${text.replyComplaint} ${staffHint}`,
    };
    const parts = [
      ...applied.done,
      applied.pick.length ? text.replyChoose([...new Set(applied.pick.filter(({ item }) => !applied.confirm.includes(item.name)).map(({ item }) => item.name))].join(", ")) : "",
      applied.confirm.length ? text.replyConfirmQty([...new Set(applied.confirm)].join(", ")) : "",
      ...applied.over.map((over) => text.replyOverLimit(over.name, over.max)),
      applied.notInCart.length ? text.replyNotInCart(applied.notInCart.join(", ")) : "",
      applied.several.length ? text.replySeveralInCart(applied.several.join(", ")) : "",
      answer.unavailable.length ? text.replyUnavailable(answer.unavailable.join(", ")) : "",
      ...answer.overLimit.map((over) => text.replyOverLimit(over.name, Math.min(over.max, chatQtyLimit(entry.maxQtyPerItem)))),
      applied.stale ? text.replyStale : "",
      answer.unmatched.length ? text.replyUnmatched(answer.unmatched.join(", ")) : "",
    ].filter(Boolean);
    if (parts.length) return parts.join(" ");
    return fixed[answer.reply] ?? text.replyUnclear;
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const typed = draft.trim();
    if (!typed || busy) return;
    setDraft("");
    // A new message from the guest ends any reply still appearing and brings the chat back to the end.
    setDoneIds(messages.filter((message) => message.reveal).map((message) => message.id));
    followRef.current = true;
    // A typed "tidak" or "itu saja" ends offers for this conversation, like the card's «Tidak».
    if (declinesMore(typed)) setOffers((current) => ({ ...current, stopped: true }));
    setBusy(true);
    const result = await askKakServi(tenant.slug, typed, cart.serviceMode === "DINE_IN" ? "dine_in" : "takeaway");
    setBusy(false);
    if (result.kind === "reply") {
      setOffline(false);
      const applied = apply(result);
      setMessages((current) => [
        ...current,
        { id: current.length, from: "guest", text: typed },
        { id: current.length + 1, from: "kak", text: answerText(result, applied), dishes: applied.pick.map(({ item }) => item), starts: applied.pick.map(({ start: written }) => written), reveal: !prefersReducedMotion(), fade: prefersReducedMotion() },
      ]);
      return;
    }
    // No model right now (switch off, quota or limit reached, or a failure): the chat goes on by searching the menu.
    setOffline(true);
    const dishes = sampleMatches(menu, typed);
    const note = result.kind === "limited" ? (result.scope === "session" ? text.limitedSession : text.limitedIp) : null;
    reply(typed, dishes, [note, dishes.length ? text.found : text.none].filter(Boolean).join(" "));
  }

  return (
    <Dialog
      onClose={close}
      labelledBy="kak-servi-title"
      ariaHidden={Boolean(activeItem)}
      returnFocus={returnFocus}
      initialFocus={inputRef}
      scrimClassName={`sheet-backdrop kak-servi-backdrop${closing ? " sheet-backdrop--closing" : ""}${easy ? " kak-servi-backdrop--easy" : ""}`}
      className={`kak-servi${easy ? " kak-servi--easy" : ""}${closing ? " item-sheet--closing" : ""}`}
      // The option sheet opens on top of the chat, beside its panel; the Dialog keeps the layers in order.
      outside={
        activeItem ? (
          <ItemSheet
            key={`${activeItem.id}:${editLine?.id ?? "new"}`}
            menu={menu}
            item={activeItem}
            editLine={editLine}
            markStoreDefaults
            start={start}
            onAdded={({ selected, unitPriceRupiah, quantity: quantityAdded }) => added(activeItem, selected, unitPriceRupiah, quantityAdded)}
            onClose={closeSheet}
          />
        ) : null
      }
    >
        <header className="kak-servi__header">
          <button className="icon-button" type="button" onClick={close} aria-label={text.back}>
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
          <Image src={avatarOf(persona)} alt="" width={36} height={36} unoptimized />
          <div>
            <h2 id="kak-servi-title">{persona.name}</h2>
            <small>{text.badge}</small>
          </div>
          {canCallStaff && !easy ? (
            <button className="kak-servi__staff" type="button" onClick={() => void callStaff()} disabled={calling} aria-busy={calling}>
              {calling ? <ServingSpinner /> : <BellRing size={17} aria-hidden="true" />}
              {text.callStaff}
            </button>
          ) : null}
          <button className="icon-button" type="button" onClick={close} aria-label={text.close(persona.name)}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        <button type="button" className="kak-servi__mode" aria-pressed={easy} onClick={toggleEasy}>
          {easy ? text.easyOff : text.easyOn}
          {easy ? null : <small>{text.easyOnNote}</small>}
        </button>
        {offline && !easy ? <p className="kak-servi__sample" role="status">{text.offline}</p> : null}

        {easy ? (
          <EasyPanel
            canCallStaff={canCallStaff}
            calling={calling}
            notice={(() => {
              const last = messages.findLast((message) => message.tone);
              return last ? { text: last.text, error: last.tone === "error" } : null;
            })()}
            onCallStaff={() => void callStaff()}
            renderDish={(dish, index) => (
              <DishCard dish={dish} index={index} onCustomize={(item) => openSheet(item)} onAdded={() => track("order.kak_servi_easy", { action: "added" })} onOpenInMenu={onOpenInMenu} />
            )}
          />
        ) : null}
        <div ref={logRef} hidden={easy} className="kak-servi__log" role="log" aria-live="polite" aria-label={text.messages(persona.name)} tabIndex={-1} onScroll={onLogScroll}>
          {messages.map((message) => (
            <div key={message.id} className={`kak-servi__message kak-servi__message--${message.from}${message.tone ? ` kak-servi__message--${message.tone}` : ""}`}>
              {message.from === "kak" ? <span className="sr-only">{`${persona.name}: `}</span> : null}
              {message.reveal ? (
                // Tapping the text shows the rest at once.
                <p
                  {...(revealing(message)
                    ? {
                        role: "button",
                        tabIndex: 0,
                        "aria-label": text.showReplyNow,
                        onClick: () => finishReveal(message.id),
                        onKeyDown: (e: ReactKeyboardEvent) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            finishReveal(message.id);
                          }
                        },
                      }
                    : {})}
                >
                  <RevealText text={message.text} done={!revealing(message)} onDone={() => finishReveal(message.id)} />
                </p>
              ) : message.fade ? (
                <FadeP text={message.text} />
              ) : (
                <p>{message.text}</p>
              )}
              {revealing(message) ? null : message.dishes?.map((dish, index) => (
                <DishCard key={`${dish.id}:${index}`} index={index} dish={dish} onCustomize={(item) => openSheet(item, undefined, null, message.starts?.[index])} onAdded={(item) => setAskFor({ item })} onOpenInMenu={onOpenInMenu} />
              ))}
              {message.offer && !revealing(message) ? (
                <OfferCard
                  offer={message.offer}
                  leaving={leavingIds.includes(message.id)}
                  onCustomize={(item) => openSheet(item)}
                  onTake={() => takeOffer(message.id, message.offer!)}
                  onPeople={(people) => void answerQuestion(message.id, message.offer!, people)}
                  onMenu={close}
                  onDecline={() => answerOffer(message.id, message.offer!, "declined")}
                  onNotFit={() => answerOffer(message.id, message.offer!, "not_fit")}
                />
              ) : null}
              {message.added && !revealing(message) ? (
                <div className="kak-servi__actions">
                  <button type="button" onClick={() => changeChoices(message.id, message.added!)} aria-label={text.changeFor(message.added.item.name)}>
                    {text.change}
                  </button>
                  <button type="button" onClick={() => openSheet(message.added!.item)} aria-label={text.anotherFor(message.added.item.name)}>
                    {text.another}
                  </button>
                </div>
              ) : null}
            </div>
          ))}
          {busy ? (
            <p className="kak-servi__typing" role="status">
              <span className="kak-servi__dots" aria-hidden="true"><i style={{ "--i": 0 } as CSSProperties} /><i style={{ "--i": 1 } as CSSProperties} /><i style={{ "--i": 2 } as CSSProperties} /></span>
              {text.thinking(persona.name)}
            </p>
          ) : null}
          {away ? (
            <button type="button" className="kak-servi__down" onClick={scrollToEnd}>
              <ArrowDown size={16} aria-hidden="true" />
              {text.scrollDown}
            </button>
          ) : null}
        </div>

        <div className="kak-servi__chips" role="group" aria-label={text.quickChips} hidden={easy}>
          {favorites.length ? (
            <button type="button" style={{ "--i": 0 } as CSSProperties} onClick={() => reply(text.favorites, favorites.slice(0, 3), text.favoritesReply)}>{text.favorites}</button>
          ) : null}
          {quickChips.map((item, index) => (
            <button key={item.id} type="button" style={{ "--i": index + 1 } as CSSProperties} onClick={() => reply(item.name, [item], text.quickChipReply(item.name))}>{item.name}</button>
          ))}
        </div>

        <section className="kak-servi__cart" aria-label={text.cart}>
          <span>
            <ShoppingBag size={18} aria-hidden="true" />
            {quantity ? <span key={quantity} className="kak-servi__cart-count">{`${copy.cartItems(quantity)} · ${formatIdr(getCartTotal(cart.lines))}`}</span> : text.cartEmpty}
          </span>
          <button className="primary-button" type="button" disabled={!quantity} onClick={() => router.push(`/order/${tenant.slug}/checkout`)}>
            {text.checkout}
          </button>
        </section>

        <form className="kak-servi__form" hidden={easy} onSubmit={(event) => void send(event)}>
          <input ref={inputRef} value={draft} aria-busy={busy} onChange={(event) => setDraft(event.target.value)} placeholder={text.placeholder} aria-label={text.placeholder} maxLength={120} autoComplete="off" enterKeyHint="send" />
          <button className="icon-button" type="submit" aria-label={text.send} disabled={!draft.trim() || busy}>
            {busy ? <ServingSpinner /> : <Send size={19} aria-hidden="true" />}
          </button>
        </form>
    </Dialog>
  );
}

/** With reduced motion a reply fades in over the reduced-motion fade, with no movement (the global rule would cut a CSS animation to 1 ms). */
function FadeP({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.animate?.({ opacity: [0, 1] }, { duration: motionV2.reducedFade });
  }, []);
  return <p ref={ref}>{text}</p>;
}

/**
 * A reply shown a word at a time. The whole text is laid out from the start (the unshown part is invisible), so what is
 * already visible never moves. Screen readers skip the pieces and get the full text once, when the reveal is over.
 */
function RevealText({ text, done, onDone }: { text: string; done: boolean; onDone: () => void }) {
  const chunks = useMemo(() => text.match(/\s*\S+\s*/g) ?? [text], [text]);
  const [count, setCount] = useState(0);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });
  const finished = done || count >= chunks.length;
  useEffect(() => {
    if (done) return;
    if (count >= chunks.length) {
      onDoneRef.current();
      return;
    }
    // The dots first, then each word after the time its length takes at the set rate (faster for a long reply, so it ends within maxRevealMs).
    const rate = Math.max(replyReveal.charsPerSecond, (text.length * 1000) / replyReveal.maxRevealMs);
    const wait = count === 0
      ? Math.min(replyReveal.typingMaxMs, replyReveal.typingMinMs + text.length * replyReveal.typingPerCharMs)
      : (chunks[count - 1]!.length * 1000) / rate;
    const timer = window.setTimeout(() => setCount((current) => current + 1), wait);
    return () => window.clearTimeout(timer);
  }, [count, chunks, text.length, done]);
  const shown = finished ? text : chunks.slice(0, count).join("");
  return (
    <>
      {count === 0 && !finished ? (
        <span className="kak-servi__dots kak-servi__dots--bubble" aria-hidden="true"><i style={{ "--i": 0 } as CSSProperties} /><i style={{ "--i": 1 } as CSSProperties} /><i style={{ "--i": 2 } as CSSProperties} /></span>
      ) : null}
      <span aria-hidden="true">
        {shown}
        {finished ? null : <span className="kak-servi__rest">{text.slice(shown.length)}</span>}
      </span>
      {done ? <span className="sr-only">{text}</span> : null}
    </>
  );
}

/** A dish in the conversation: its price (a floor when choices can raise it), and the control that suits it. */
function DishCard({ dish, index, onCustomize, onAdded, onOpenInMenu }: { dish: MenuItem; index: number; onCustomize: (item: MenuItem) => void; onAdded: (item: MenuItem) => void; onOpenInMenu: (item: MenuItem) => void }) {
  const { menu, copy, cart } = useOrder();
  const text = copy.kakServi;
  const { priceRupiah, from } = startingPrice(dish);
  const price = formatIdr(priceRupiah);
  const deep = isTooDeepForChat(dish);
  // "Perlu pilihan dulu" is true only until the guest has picked: then the card says what is in the cart and offers nothing more.
  const inCart = !deep && hasRequiredChoice(dish) ? cart.lines.filter((line) => line.menuItemId === dish.id).reduce((sum, line) => sum + line.quantity, 0) : 0;
  return (
    <article className="kak-servi__dish" style={{ "--i": index } as CSSProperties}>
      <span>
        <strong>{dish.name}</strong>
        <small>{from ? text.startingFrom(price) : price}</small>
        {inCart ? <small>{copy.inCart(inCart)}</small> : deep ? <small>{text.openInMenuNote}</small> : hasRequiredChoice(dish) ? <small>{text.needsChoices}</small> : null}
      </span>
      {inCart ? null : deep ? (
        <button type="button" className="kak-servi__menu-link" onClick={() => onOpenInMenu(dish)} aria-label={`${text.openInMenu}: ${dish.name}`}>
          {text.openInMenu}
        </button>
      ) : (
        <DishAddControl menu={menu} menuItem={dish} onCustomize={onCustomize} onAdded={onAdded} />
      )}
    </article>
  );
}

/**
 * An offer in the conversation: the dish, one reason line only when the data supports it, equal "add" and "no" buttons, and a small
 * "tidak pas". A size step or extra portions show the server's price and change the cart only on the button; the threshold nudge
 * is text with a way back to the menu; the question is a row of numbers (ROB-05c to 05e).
 */
function OfferCard({ offer, leaving, onCustomize, onTake, onPeople, onMenu, onDecline, onNotFit }: { offer: Offer; leaving: boolean; onCustomize: (item: MenuItem) => void; onTake: () => void; onPeople: (people: number | null) => void; onMenu: () => void; onDecline: () => void; onNotFit: () => void }) {
  const { menu, copy } = useOrder();
  const text = copy.kakServi;
  const action = offer.action;
  const className = leaving ? "kak-servi__dish kak-servi__offer kak-servi__dish--leaving" : "kak-servi__dish kak-servi__offer";
  if (action?.kind === "question") {
    return (
      <article className={className} inert={leaving || undefined}>
        <div className="kak-servi__offer-actions" role="group" aria-label={text.headcountLabel}>
          {[1, 2, 3, 4, 5].map((people) => (
            <button key={people} type="button" onClick={() => onPeople(people)}>{text.headcountChoice(people)}</button>
          ))}
          <button type="button" onClick={() => onPeople(null)}>{text.headcountSkip}</button>
        </div>
      </article>
    );
  }
  if (action?.kind === "nudge") {
    return (
      <article className={className} inert={leaving || undefined}>
        <div className="kak-servi__offer-actions">
          <button type="button" onClick={onMenu}>{text.offerMenu}</button>
          <button type="button" onClick={onDecline}>{text.offerNo}</button>
        </div>
        <button type="button" className="kak-servi__not-fit" onClick={onNotFit}>{text.offerNotFit}</button>
      </article>
    );
  }
  if (!offer.dish) return null;
  if (action) {
    return (
      <article className={className} inert={leaving || undefined}>
        <span>
          <strong>{offer.dish.name}</strong>
          <small>{action.kind === "upsize" ? text.offerUpsizeFor(formatIdr(offer.priceRupiah)) : action.kind === "bundle" ? text.offerBundleFor(formatIdr(offer.priceRupiah)) : text.offerPortionFor(formatIdr(offer.priceRupiah))}</small>
        </span>
        <div className="kak-servi__offer-actions">
          <button type="button" onClick={onTake}>{action.kind === "upsize" ? text.offerUpsize(action.optionName) : action.kind === "bundle" ? text.offerBundle : text.offerPortion(action.addQuantity)}</button>
          <button type="button" onClick={onDecline}>{text.offerNo}</button>
        </div>
        <button type="button" className="kak-servi__not-fit" onClick={onNotFit}>{text.offerNotFit}</button>
      </article>
    );
  }
  const { priceRupiah, from } = startingPrice(offer.dish);
  const price = formatIdr(priceRupiah);
  const reason = offerReason(offer.way) === "together" ? text.offerReasonTogether : null;
  return (
    <article className={className} inert={leaving || undefined}>
      <span>
        <strong>{offer.dish.name}</strong>
        <small>{from ? text.startingFrom(price) : price}</small>
        {reason ? <small className="kak-servi__reason">{reason}</small> : null}
      </span>
      <div className="kak-servi__offer-actions">
        <DishAddControl menu={menu} menuItem={offer.dish} onCustomize={onCustomize} />
        <button type="button" onClick={onDecline}>{text.offerNo}</button>
      </div>
      <button type="button" className="kak-servi__not-fit" onClick={onNotFit}>{text.offerNotFit}</button>
    </article>
  );
}
