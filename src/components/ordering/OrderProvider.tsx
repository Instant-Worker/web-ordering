"use client";

import { browserStore, rememberOrder } from "@/lib/ordering/order-history";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { orderingBlock, orderingMessage, type OrderingBlock } from "@/lib/ordering/availability";
import { dishesOverLimit, refusedAddNotice, findPlainLine, getCartLineUnitPrice, getCartTotal, mergeCartLine, repriceCartLines, setLineChoices, setLineNote, setLineQuantity } from "@/lib/ordering/cart";
import { adoptOtherTabCart, cartStorageKey, rememberLineIds, restoreCart, sameCartLines, serializeCart, type StoredCheckout } from "@/lib/ordering/cart-storage";
import { defaultLocale, getOrderingCopy, isLocale, type Locale, type OrderingCopy } from "@/lib/ordering/copy";
import { createDemoOrder, demoPrefix } from "@/lib/ordering/demo-payment";
import { localizeCartLines, localizeMenu } from "@/lib/ordering/menu-locale";
import { cartSignature, sendOrder, type OrderResult } from "@/lib/ordering/guest-order";
import { fetchLoyalty, type LoyaltyView } from "@/lib/ordering/loyalty";
import { setTelemetryContext, track } from "@/lib/telemetry/browser";
import type { CartLine, CartState, DemoOrder, MenuItem, MenuSnapshot, OrderEntry, OrderingAvailability, PaymentChannel, PlacedOrder, SelectedModifierOption, ServiceMode, TenantConfig } from "@/types/ordering";

const LOCALE_STORAGE_KEY = "servana-order-locale";
const NO_MENUS: Partial<Record<ServiceMode, MenuSnapshot>> = {};

/** The language the guest picked on an earlier visit, or the default when there is none or storage is blocked. */
function storedLocale(): Locale {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(stored) ? stored : defaultLocale;
  } catch {
    return defaultLocale;
  }
}

interface OrderContextValue {
  tenant: TenantConfig;
  /** The menu of the store and channel the guest came in through. */
  menu: MenuSnapshot;
  /** The store and, for a table QR, the table this visit belongs to. */
  entry: OrderEntry;
  /** Why guests cannot order right now (e-menu, paused, closed), or null when they can. */
  orderingBlock: OrderingBlock | null;
  /** The merchant's own note with a pause or closed day, shown as written in both languages. */
  storeMessage: string | null;
  locale: Locale;
  copy: OrderingCopy;
  setLocale: (locale: Locale) => void;
  cart: CartState;
  setServiceMode: (serviceMode: ServiceMode) => void;
  addCartLine: (line: Omit<CartLine, "id">) => void;
  /** Adds several lines at once ("Pesan lagi"); returns the names of the dishes the store's maximum per dish refused. */
  addCartLines: (lines: Omit<CartLine, "id">[]) => string[];
  /** Adds one of a dish that has no customizations. */
  quickAdd: (menu: MenuSnapshot, menuItem: MenuItem) => void;
  /** Removes one of a dish added without customizations or a note. */
  quickRemove: (menuItemId: string) => void;
  /** The dish most recently added, used to offer something that goes with it. */
  lastAddedMenuItemId: string | null;
  clearLastAdded: () => void;
  updateLineQuantity: (lineId: string, quantity: number) => void;
  /** Changes one line's note from the cart (#367); a line that becomes the same as another joins it. */
  updateLineNote: (lineId: string, note: string) => void;
  /** Replaces one line's choices from the cart (UI v2, ORD2-12e); a line that becomes the same as another joins it. */
  updateLineChoices: (lineId: string, selected: SelectedModifierOption[]) => void;
  removeLine: (lineId: string) => void;
  toastMessage: string | null;
  showToast: (message: string) => void;
  dismissToast: () => void;
  demoOrder: DemoOrder | null;
  completeDemoPayment: (paymentChannel: PaymentChannel) => DemoOrder | null;
  clearDemoOrder: () => void;
  /** The order the server saved in this visit, shown on the status page. */
  placedOrder: PlacedOrder | null;
  /**
   * Sends the cart as a real order. Repeating it for the same cart never orders twice. An order paid
   * online first keeps the cart until its payment is verified, so a guest whose payment fails can try again.
   */
  placeOrder: (input: PlaceOrderInput) => Promise<OrderResult<PlacedOrder>>;
  clearPlacedOrder: () => void;
  /** The guest's points and vouchers (ADR-035); null until read, or when this store has no points. */
  loyalty: LoyaltyView | null;
  setLoyalty: (view: LoyaltyView | null) => void;
  /** The voucher code the guest chose for this order. The server prices it and may refuse it. */
  voucherCode: string | null;
  setVoucherCode: (code: string | null) => void;
  /** Opens or closes the points sheet. */
  loyaltyOpen: boolean;
  setLoyaltyOpen: (open: boolean) => void;
  /** Empties the cart once an order paid online first is paid. */
  clearCart: () => void;
  /** Starts a new checkout for the same cart (after a payment that failed or ran out of time), so it becomes a new order. */
  restartCheckout: () => void;
}

interface PlaceOrderInput {
  customerName: string;
  customerPhone: string;
  expectedGrandTotal: number;
  paymentChannel?: PaymentChannel;
  /** The exact bank or wallet inside the channel, when the guest picked one (`va_bca`). */
  paymentMethod?: string;
  formAnswers?: Record<string, string>;
  /** A pickup slot from the quote, for a scheduled takeaway order. */
  scheduledFor?: string;
  /** What the guest typed in "Nomor buzzer"; the server judges it against the store's setting. */
  buzzerNumber?: string;
}

const OrderContext = createContext<OrderContextValue | null>(null);

export function OrderProvider({
  tenant,
  menu: firstMenu,
  menus = NO_MENUS,
  entry,
  ordering,
  children,
}: {
  tenant: TenantConfig;
  menu: MenuSnapshot;
  /** The menu priced for each service mode; prices can differ between dine in and takeaway. */
  menus?: Partial<Record<ServiceMode, MenuSnapshot>>;
  entry: OrderEntry;
  ordering: OrderingAvailability;
  children: ReactNode;
}) {
  const [cart, setCart] = useState<CartState>({
    tenantId: tenant.id,
    serviceMode: tenant.serviceModes[0] ?? null,
    lines: [],
  });
  const menu = (cart.serviceMode && menus[cart.serviceMode]) || firstMenu;
  const [locale, setLocaleState] = useState<Locale>(defaultLocale);
  const [lastAddedMenuItemId, setLastAddedMenuItemId] = useState<string | null>(null);
  // One idempotency key per checkout: a retry after a dropped connection reuses it; a changed cart gets a
  // new one. The name, phone and voucher are payload: changing them after a lost answer returns the order
  // already placed, never a second one. It is kept with the cart, so this holds across a reload too.
  const attemptRef = useRef<StoredCheckout | null>(null);
  // Every line id this tab has held or read, oldest first, saved with the cart as `known` (#500 review): the
  // other tab drops a line of its own only when this tab knew it, so a removal here is never undone there.
  const knownIdsRef = useRef<string[]>([]);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimeoutRef = useRef<number | null>(null);
  const showToast = useCallback((message: string) => {
    if (toastTimeoutRef.current) window.clearTimeout(toastTimeoutRef.current);
    setToastMessage(message);
    toastTimeoutRef.current = window.setTimeout(() => setToastMessage(null), 3200);
  }, []);
  // A toast still showing when the provider goes away must not fire its timer afterwards (#1260).
  useEffect(
    () => () => {
      if (toastTimeoutRef.current) window.clearTimeout(toastTimeoutRef.current);
    },
    [],
  );

  // The cart survives a reload in this browser (#164). It is read after the first render, so the server
  // page and the first client render agree, and saved only once it was read.
  const cartKey = cartStorageKey(tenant.id, entry.storeId, entry.table?.id);
  const [cartRestored, setCartRestored] = useState(false);
  useEffect(() => {
    let restored: ReturnType<typeof restoreCart> = null;
    try {
      restored = restoreCart(window.localStorage.getItem(cartKey), {
        tenantId: tenant.id,
        serviceModes: tenant.serviceModes,
        menuFor: (mode) => (mode && menus[mode]) || firstMenu,
        now: Date.now(),
        keepEmpty: true,
      });
    } catch {
      // Storage can be blocked; the cart then lasts for this visit only.
    }
    const frame = window.requestAnimationFrame(() => {
      if (restored) {
        setCart(restored.cart);
        attemptRef.current = restored.attempt;
        seenIdsRef.current = new Set(restored.cart.lines.map((line) => line.id));
        knownIdsRef.current = rememberLineIds(knownIdsRef.current, restored.cart.lines);
        // A cart saved before the store lowered its maximum comes back as it was, never trimmed, and
        // says so when it loads rather than at checkout, naming every dish over it (#267, #272). The
        // guest's language is read here: `locale` is still the default until its own effect has run.
        const over = dishesOverLimit(restored.cart.lines, entry.maxQtyPerItem);
        if (over.length && entry.maxQtyPerItem !== undefined) {
          showToast(getOrderingCopy(storedLocale()).qtyOver(entry.maxQtyPerItem, over.map((dish) => dish.name)));
        }
        // A line whose choices no longer fit the menu left the cart: say which dish, never silently (#525 QA N3).
        if (restored.dropped.length) showToast(getOrderingCopy(storedLocale()).choicesChanged(restored.dropped));
      }
      setCartRestored(true);
    });
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per page load and cart
  }, [cartKey]);
  // The lines this tab holds, for comparing with what another tab saved without re-rendering on every write.
  const shownLinesRef = useRef(cart.lines);
  // The lines of the last cart read from storage, to tell a line another tab removed from one it never saw.
  const seenIdsRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    shownLinesRef.current = cart.lines;
  }, [cart.lines]);
  // Another tab at the same store and table saved the cart (#390): take its cart, so the next add here lands
  // on top of the other tab's instead of overwriting it, and an order the other tab sent empties this one.
  useEffect(() => {
    if (!cartRestored) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== cartKey || event.storageArea !== window.localStorage) return;
      // Only a removal empties the cart: the other tab sent the order or emptied it.
      const restored =
        event.newValue === null
          ? null
          : restoreCart(event.newValue, {
              tenantId: tenant.id,
              serviceModes: tenant.serviceModes,
              menuFor: (mode) => (mode && menus[mode]) || firstMenu,
              now: Date.now(),
            });
      // A cart this page cannot read (lines not on its menu, an old version) changes nothing here.
      if (event.newValue !== null && !restored) return;
      const incoming = restored?.cart.lines ?? [];
      const writerSaw = restored?.known ? new Set(restored.known) : seenIdsRef.current;
      const lines = restored ? adoptOtherTabCart(shownLinesRef.current, incoming, writerSaw) : [];
      seenIdsRef.current = new Set(incoming.map((line) => line.id));
      knownIdsRef.current = rememberLineIds(knownIdsRef.current, incoming);
      if (sameCartLines(shownLinesRef.current, lines)) return;
      attemptRef.current = restored?.attempt ?? null;
      setCart((current) => ({ ...current, serviceMode: restored?.cart.serviceMode ?? current.serviceMode, lines }));
      showToast(getOrderingCopy(storedLocale()).cartChangedInOtherTab);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the menus are this page's; the key names the cart
  }, [cartKey, cartRestored]);
  useEffect(() => {
    if (!cartRestored) return;
    try {
      knownIdsRef.current = rememberLineIds(knownIdsRef.current, cart.lines);
      if (cart.lines.length) window.localStorage.setItem(cartKey, serializeCart(cart, attemptRef.current, Date.now(), knownIdsRef.current));
      else window.localStorage.removeItem(cartKey);
    } catch {
      // Full or blocked storage: the cart still works for this visit.
    }
  }, [cart, cartKey, cartRestored]);

  useEffect(() => {
    // Storage can be blocked; the default language still works.
    const stored = storedLocale();
    if (stored !== defaultLocale) {
      const frame = window.requestAnimationFrame(() => setLocaleState(stored));
      return () => window.cancelAnimationFrame(frame);
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // One visit per guest page load: which merchant and store, and how the guest came in.
  const visitRef = useRef(false);
  useEffect(() => {
    if (visitRef.current) return;
    visitRef.current = true;
    setTelemetryContext({ service: "order", merchantId: tenant.id, merchantSlug: tenant.slug, storeId: entry.storeId });
    track("order.visit_started", {
      entry: entry.table ? "table" : "store",
      service_mode: tenant.serviceModes[0] ?? null,
      locale: document.documentElement.lang || defaultLocale,
      dish_count: firstMenu.menuItems.length,
      category_count: firstMenu.categories.filter((category) => category.id !== "all").length,
    });
  }, [tenant, entry, firstMenu]);

  const setLocale = useCallback((nextLocale: Locale) => {
    if (nextLocale !== locale) track("order.language_changed", { from: locale, to: nextLocale });
    setLocaleState(nextLocale);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, nextLocale);
    } catch {
      // Keep the choice for this visit only.
    }
  }, [locale]);
  const [demoOrder, setDemoOrder] = useState<DemoOrder | null>(null);

  const setServiceMode = useCallback((serviceMode: ServiceMode) => {
    if (cart.serviceMode !== serviceMode) track("order.service_mode_changed", { from: cart.serviceMode, to: serviceMode });
    const priced = menus[serviceMode];
    setCart((current) => ({ ...current, serviceMode, lines: priced ? repriceCartLines(current.lines, priced) : current.lines }));
  }, [cart.serviceMode, menus]);

  const maxQty = entry.maxQtyPerItem;

  const addLine = useCallback((line: Omit<CartLine, "id">, method: "quick" | "sheet") => {
    // The store's "Jumlah maksimal per dish" (#216), counted over every line of the dish: an add past it
    // is refused whole, never trimmed, and the guest is told why. An add that fills it exactly is a
    // success; the disabled "+" and its note say the rest (#267).
    const refused = refusedAddNotice(cart.lines, line, maxQty, getOrderingCopy(locale));
    if (refused) {
      showToast(refused);
      return;
    }
    track("order.cart_item_added", {
      dish_id: line.menuItemId,
      dish_name: line.menuItemName,
      quantity: line.quantity,
      unit_price_rupiah: getCartLineUnitPrice(line),
      customization_count: line.selectedModifierOptions.length,
      has_note: line.note.length > 0,
      method,
    });
    setCart((current) => {
      if (line.tenantId !== current.tenantId) {
        throw new Error("Cannot add a cart line from another tenant");
      }

      return {
        ...current,
        lines: mergeCartLine(current.lines, line, () => crypto.randomUUID(), maxQty),
      };
    });
    setLastAddedMenuItemId(line.menuItemId);
  }, [cart.lines, maxQty, showToast, locale]);

  const addCartLine = useCallback((line: Omit<CartLine, "id">) => addLine(line, "sheet"), [addLine]);

  const addCartLines = useCallback((incoming: Omit<CartLine, "id">[]) => {
    // Each line is judged against the cart plus the lines before it, as a tap on each would be.
    let held = cart.lines;
    const refused: string[] = [];
    const accepted = incoming.filter((line) => {
      const next = mergeCartLine(held, line, () => crypto.randomUUID(), maxQty);
      if (next === held) {
        refused.push(line.menuItemName);
        return false;
      }
      held = next;
      return true;
    });
    for (const line of accepted) {
      track("order.cart_item_added", {
        dish_id: line.menuItemId,
        dish_name: line.menuItemName,
        quantity: line.quantity,
        unit_price_rupiah: getCartLineUnitPrice(line),
        customization_count: line.selectedModifierOptions.length,
        has_note: line.note.length > 0,
        method: "reorder",
      });
    }
    if (accepted.length) {
      setCart((current) => ({
        ...current,
        lines: accepted.reduce((lines, line) => mergeCartLine(lines, line, () => crypto.randomUUID(), maxQty), current.lines),
      }));
    }
    return refused;
  }, [cart.lines, maxQty]);

  const quickAdd = useCallback((menu: MenuSnapshot, menuItem: MenuItem) => {
    addLine({
      tenantId: tenant.id,
      menuSnapshotId: menu.id,
      menuItemId: menuItem.id,
      menuItemName: menuItem.name,
      basePriceRupiah: menuItem.priceRupiah,
      quantity: 1,
      selectedModifierOptions: [],
      note: "",
    }, "quick");
  }, [addLine, tenant.id]);

  const quickRemove = useCallback((menuItemId: string) => {
    if (findPlainLine(cart.lines, menuItemId)) track("order.cart_item_removed", { dish_id: menuItemId, quantity: 1, method: "quick" });
    setCart((current) => {
      const line = findPlainLine(current.lines, menuItemId);
      if (!line) return current;
      return {
        ...current,
        lines:
          line.quantity > 1
            ? current.lines.map((existing) => (existing.id === line.id ? { ...existing, quantity: existing.quantity - 1 } : existing))
            : current.lines.filter((existing) => existing.id !== line.id),
      };
    });
  }, [cart.lines]);

  const clearLastAdded = useCallback(() => setLastAddedMenuItemId(null), []);

  const updateLineQuantity = useCallback((lineId: string, quantity: number) => {
    const line = cart.lines.find((existing) => existing.id === lineId);
    if (line && quantity < 1) track("order.cart_item_removed", { dish_id: line.menuItemId, quantity: line.quantity, method: "cart" });
    else if (line && quantity !== line.quantity) track("order.cart_quantity_changed", { dish_id: line.menuItemId, from: line.quantity, to: quantity });
    setCart((current) => ({ ...current, lines: setLineQuantity(current.lines, lineId, quantity, maxQty) }));
  }, [cart.lines, maxQty]);

  const updateLineNote = useCallback((lineId: string, note: string) => {
    setCart((current) => ({ ...current, lines: setLineNote(current.lines, lineId, note) }));
  }, []);

  const updateLineChoices = useCallback((lineId: string, selected: SelectedModifierOption[]) => {
    setCart((current) => ({ ...current, lines: setLineChoices(current.lines, lineId, selected) }));
  }, []);

  const removeLine = useCallback((lineId: string) => {
    const line = cart.lines.find((existing) => existing.id === lineId);
    if (line) track("order.cart_item_removed", { dish_id: line.menuItemId, quantity: line.quantity, method: "cart" });
    setCart((current) => ({
      ...current,
      lines: current.lines.filter((line) => line.id !== lineId),
    }));
  }, [cart.lines]);


  const dismissToast = useCallback(() => {
    if (toastTimeoutRef.current) window.clearTimeout(toastTimeoutRef.current);
    setToastMessage(null);
  }, []);

  const completeDemoPayment = useCallback((paymentChannel: PaymentChannel) => {
    // A simulated payment must never reach a real guest (#162): the demo is a development aid only.
    if (process.env.NODE_ENV === "production") return null;
    const amountRupiah = getCartTotal(cart.lines);
    if (!amountRupiah) return null;

    const nextDemoOrder = createDemoOrder({
      // The merchant's own prefix, never another merchant's (#162). Demo orders exist only in development.
      id: `${demoPrefix(tenant.slug)}-DEMO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      tenantId: tenant.id,
      amountRupiah,
      paymentChannel,
    });

    track("order.payment_completed", { channel: paymentChannel, total_rupiah: amountRupiah, demo: true });
    setDemoOrder(nextDemoOrder);
    setCart((current) => ({ ...current, lines: [] }));
    setLastAddedMenuItemId(null);
    return nextDemoOrder;
  }, [cart.lines, tenant.id, tenant.slug]);

  const clearDemoOrder = useCallback(() => setDemoOrder(null), []);

  const [placedOrder, setPlacedOrder] = useState<PlacedOrder | null>(null);
  const [loyalty, setLoyalty] = useState<LoyaltyView | null>(null);
  const [voucherCode, setVoucherCode] = useState<string | null>(null);
  const [loyaltyOpen, setLoyaltyOpen] = useState(false);

  // Points are read once per page load. A merchant without a saved, active points programme, one whose
  // programme asks for a WhatsApp code that cannot be sent, or a page without a database (the demo)
  // answers `available: false` or an error, and the points button and voucher field stay hidden.
  useEffect(() => {
    let live = true;
    void fetchLoyalty(tenant.slug).then((result) => {
      if (live && result.ok) setLoyalty(result.value);
    });
    return () => {
      live = false;
    };
  }, [tenant.slug]);

  const placeOrder = useCallback(async (input: PlaceOrderInput) => {
    const serviceMode = cart.serviceMode ?? tenant.serviceModes[0];
    if (!serviceMode) return { ok: false as const, error: { code: "channel_unavailable", message: "" } };
    // Another payment method is another payment page, so it is a new checkout; the unpaid one simply runs out.
    // Another pickup time is another order too: a slot refused as gone is not resent under the old key.
    const signature = `${cartSignature(serviceMode, cart.lines)}|${input.paymentChannel ?? ""}|${input.paymentMethod ?? ""}|${input.scheduledFor ?? ""}`;
    if (attemptRef.current?.signature !== signature) {
      attemptRef.current = { signature, key: crypto.randomUUID() };
      // Saved before sending, so a reload while the answer is on its way resends under the same key.
      try {
        window.localStorage.setItem(cartKey, serializeCart(cart, attemptRef.current, Date.now(), knownIdsRef.current));
      } catch {
        // Kept for this visit only.
      }
    }
    const result = await sendOrder(tenant.slug, {
      idempotencyKey: attemptRef.current.key,
      storeId: entry.storeId,
      tableId: entry.table?.id ?? null,
      modeId: entry.modeId ?? null,
      serviceMode,
      lines: cart.lines,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      expectedGrandTotal: input.expectedGrandTotal,
      voucherCode,
      paymentChannel: input.paymentChannel,
      paymentMethod: input.paymentMethod,
      formAnswers: input.formAnswers,
      scheduledFor: input.scheduledFor,
      buzzerNumber: input.buzzerNumber,
    });
    if (result.ok) {
      setPlacedOrder(result.value);
      rememberOrder(browserStore(), { id: result.value.id, slug: tenant.slug, brand: tenant.name, orderNo: result.value.orderNo, at: Date.now() }, Date.now());
      // Waiting for payment: the same key brings this order back if the guest pays it later, and the
      // cart and its voucher stay, so a retry prices the same order again.
      if (result.value.status !== "pending_payment") {
        attemptRef.current = null;
        setVoucherCode(null);
        setCart((current) => ({ ...current, lines: [] }));
        setLastAddedMenuItemId(null);
      }
    }
    return result;
  }, [cart, cartKey, entry.modeId, entry.storeId, entry.table?.id, tenant.serviceModes, tenant.slug, tenant.name, voucherCode]);

  const clearPlacedOrder = useCallback(() => setPlacedOrder(null), []);

  const clearCart = useCallback(() => {
    attemptRef.current = null;
    setVoucherCode(null);
    setCart((current) => (current.lines.length ? { ...current, lines: [] } : current));
    setLastAddedMenuItemId(null);
  }, []);

  const restartCheckout = useCallback(() => {
    attemptRef.current = null;
    setPlacedOrder(null);
  }, []);

  const copy = getOrderingCopy(locale);
  const block = orderingBlock(ordering);
  const storeMessage = orderingMessage(ordering);
  // Pages see the menu and the cart in the guest's language; ids and prices are the same in both.
  const shownMenu = useMemo(() => localizeMenu(menu, locale), [menu, locale]);
  const shownCart = useMemo(() => ({ ...cart, lines: localizeCartLines(cart.lines, shownMenu) }), [cart, shownMenu]);

  const value = useMemo(
    () => ({
      tenant, menu: shownMenu, entry, orderingBlock: block, storeMessage, locale, copy, setLocale, cart: shownCart, setServiceMode, addCartLine, addCartLines, quickAdd, quickRemove,
      lastAddedMenuItemId, clearLastAdded, updateLineQuantity, updateLineNote, updateLineChoices, removeLine,
      toastMessage, showToast, dismissToast, demoOrder, completeDemoPayment, clearDemoOrder,
      placedOrder, placeOrder, clearPlacedOrder, clearCart, restartCheckout,
      loyalty, setLoyalty, voucherCode, setVoucherCode, loyaltyOpen, setLoyaltyOpen,
    }),
    [tenant, shownMenu, entry, block, storeMessage, locale, copy, setLocale, shownCart, setServiceMode, addCartLine, addCartLines, quickAdd, quickRemove, lastAddedMenuItemId, clearLastAdded, updateLineQuantity, updateLineNote, updateLineChoices, removeLine, toastMessage, showToast, dismissToast, demoOrder, completeDemoPayment, clearDemoOrder, placedOrder, placeOrder, clearPlacedOrder, clearCart, restartCheckout, loyalty, voucherCode, loyaltyOpen],
  );

  return <OrderContext.Provider value={value}>{children}</OrderContext.Provider>;
}

const noop = () => {};
const PREVIEW_ORDER_REFUSED: OrderResult<PlacedOrder> = { ok: false, error: { code: "other", message: "Pratinjau tidak mengirim pesanan." } };

/**
 * Serves the guest components to Servana Studio's previews without a guest session: no cart in
 * storage, no telemetry, nothing sent. The preview owns the language and service mode, so the real
 * language toggle and service chip still work inside it.
 */
export function OrderPreviewProvider({
  tenant,
  menu,
  entry,
  ordering,
  locale,
  onLocaleChange,
  serviceMode,
  onServiceModeChange,
  children,
}: {
  tenant: TenantConfig;
  menu: MenuSnapshot;
  entry: OrderEntry;
  ordering: OrderingAvailability;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  serviceMode: ServiceMode | null;
  onServiceModeChange: (serviceMode: ServiceMode) => void;
  children: ReactNode;
}) {
  const value = useMemo<OrderContextValue>(
    () => ({
      tenant,
      // The guest pages read the menu already in the chosen language, as OrderProvider serves it.
      menu: localizeMenu(menu, locale),
      entry,
      orderingBlock: orderingBlock(ordering),
      storeMessage: orderingMessage(ordering),
      locale,
      copy: getOrderingCopy(locale),
      setLocale: onLocaleChange,
      cart: { tenantId: tenant.id, serviceMode, lines: [] },
      setServiceMode: onServiceModeChange,
      addCartLine: noop,
      addCartLines: () => [],
      quickAdd: noop,
      quickRemove: noop,
      lastAddedMenuItemId: null,
      clearLastAdded: noop,
      updateLineQuantity: noop,
      updateLineNote: noop,
      updateLineChoices: noop,
      removeLine: noop,
      toastMessage: null,
      showToast: noop,
      dismissToast: noop,
      demoOrder: null,
      completeDemoPayment: () => null,
      clearDemoOrder: noop,
      placedOrder: null,
      placeOrder: async () => PREVIEW_ORDER_REFUSED,
      clearPlacedOrder: noop,
      clearCart: noop,
      restartCheckout: noop,
      // The preview has no guest, so no points or vouchers (ADR-035).
      loyalty: null,
      setLoyalty: noop,
      voucherCode: null,
      setVoucherCode: noop,
      loyaltyOpen: false,
      setLoyaltyOpen: noop,
    }),
    [tenant, menu, entry, ordering, locale, onLocaleChange, serviceMode, onServiceModeChange],
  );
  return <OrderContext.Provider value={value}>{children}</OrderContext.Provider>;
}

export function useOrder() {
  const value = useContext(OrderContext);

  if (!value) {
    throw new Error("useOrder must be used inside OrderProvider");
  }

  return value;
}
