"use client";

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
import { findPlainLine, getCartTotal, mergeCartLine } from "@/lib/ordering/cart";
import { defaultLocale, getOrderingCopy, isLocale, type Locale, type OrderingCopy } from "@/lib/ordering/copy";
import { createDemoOrder } from "@/lib/ordering/demo-payment";
import { cartSignature, sendOrder, type OrderResult } from "@/lib/ordering/guest-order";
import type { CartLine, CartState, DemoOrder, MenuItem, MenuSnapshot, OrderEntry, PaymentChannel, PlacedOrder, ServiceMode, TenantConfig } from "@/types/ordering";

const LOCALE_STORAGE_KEY = "servana-order-locale";

interface OrderContextValue {
  tenant: TenantConfig;
  /** The menu of the store and channel the guest came in through. */
  menu: MenuSnapshot;
  /** The store and, for a table QR, the table this visit belongs to. */
  entry: OrderEntry;
  locale: Locale;
  copy: OrderingCopy;
  setLocale: (locale: Locale) => void;
  cart: CartState;
  setServiceMode: (serviceMode: ServiceMode) => void;
  addCartLine: (line: Omit<CartLine, "id">) => void;
  /** Adds one of a dish that has no customizations. */
  quickAdd: (menu: MenuSnapshot, menuItem: MenuItem) => void;
  /** Removes one of a dish added without customizations or a note. */
  quickRemove: (menuItemId: string) => void;
  /** The dish most recently added, used to offer something that goes with it. */
  lastAddedMenuItemId: string | null;
  clearLastAdded: () => void;
  updateLineQuantity: (lineId: string, quantity: number) => void;
  removeLine: (lineId: string) => void;
  toastMessage: string | null;
  showToast: (message: string) => void;
  dismissToast: () => void;
  demoOrder: DemoOrder | null;
  completeDemoPayment: (paymentChannel: PaymentChannel) => DemoOrder | null;
  clearDemoOrder: () => void;
  /** The order the server saved in this visit, shown on the status page. */
  placedOrder: PlacedOrder | null;
  /** Sends the cart as a real order. Repeating it for the same cart never orders twice. */
  placeOrder: (input: { customerName: string; expectedGrandTotal: number }) => Promise<OrderResult<PlacedOrder>>;
  clearPlacedOrder: () => void;
}

const OrderContext = createContext<OrderContextValue | null>(null);

export function OrderProvider({
  tenant,
  menu,
  entry,
  children,
}: {
  tenant: TenantConfig;
  menu: MenuSnapshot;
  entry: OrderEntry;
  children: ReactNode;
}) {
  const [cart, setCart] = useState<CartState>({
    tenantId: tenant.id,
    serviceMode: tenant.serviceModes[0] ?? null,
    lines: [],
  });
  const [locale, setLocaleState] = useState<Locale>(defaultLocale);
  const [lastAddedMenuItemId, setLastAddedMenuItemId] = useState<string | null>(null);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (isLocale(stored)) {
        const frame = window.requestAnimationFrame(() => setLocaleState(stored));
        return () => window.cancelAnimationFrame(frame);
      }
    } catch {
      // Storage can be blocked; the default language still works.
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((nextLocale: Locale) => {
    setLocaleState(nextLocale);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, nextLocale);
    } catch {
      // Keep the choice for this visit only.
    }
  }, []);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [demoOrder, setDemoOrder] = useState<DemoOrder | null>(null);
  const toastTimeoutRef = useRef<number | null>(null);

  const setServiceMode = useCallback((serviceMode: ServiceMode) => {
    setCart((current) => ({ ...current, serviceMode }));
  }, []);

  const addCartLine = useCallback((line: Omit<CartLine, "id">) => {
    setCart((current) => {
      if (line.tenantId !== current.tenantId) {
        throw new Error("Cannot add a cart line from another tenant");
      }

      return {
        ...current,
        lines: mergeCartLine(current.lines, line, () => crypto.randomUUID()),
      };
    });
    setLastAddedMenuItemId(line.menuItemId);
  }, []);

  const quickAdd = useCallback((menu: MenuSnapshot, menuItem: MenuItem) => {
    addCartLine({
      tenantId: tenant.id,
      menuSnapshotId: menu.id,
      menuItemId: menuItem.id,
      menuItemName: menuItem.name,
      basePriceRupiah: menuItem.priceRupiah,
      quantity: 1,
      selectedModifierOptions: [],
      note: "",
    });
  }, [addCartLine, tenant.id]);

  const quickRemove = useCallback((menuItemId: string) => {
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
  }, []);

  const clearLastAdded = useCallback(() => setLastAddedMenuItemId(null), []);

  const updateLineQuantity = useCallback((lineId: string, quantity: number) => {
    setCart((current) => ({
      ...current,
      lines:
        quantity < 1
          ? current.lines.filter((line) => line.id !== lineId)
          : current.lines.map((line) => (line.id === lineId ? { ...line, quantity } : line)),
    }));
  }, []);

  const removeLine = useCallback((lineId: string) => {
    setCart((current) => ({
      ...current,
      lines: current.lines.filter((line) => line.id !== lineId),
    }));
  }, []);

  const showToast = useCallback((message: string) => {
    if (toastTimeoutRef.current) window.clearTimeout(toastTimeoutRef.current);
    setToastMessage(message);
    toastTimeoutRef.current = window.setTimeout(() => setToastMessage(null), 3200);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimeoutRef.current) window.clearTimeout(toastTimeoutRef.current);
    setToastMessage(null);
  }, []);

  const completeDemoPayment = useCallback((paymentChannel: PaymentChannel) => {
    const amountRupiah = getCartTotal(cart.lines);
    if (!amountRupiah) return null;

    const nextDemoOrder = createDemoOrder({
      id: `NSTRO-DEMO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      tenantId: tenant.id,
      amountRupiah,
      paymentChannel,
    });

    setDemoOrder(nextDemoOrder);
    setCart((current) => ({ ...current, lines: [] }));
    setLastAddedMenuItemId(null);
    return nextDemoOrder;
  }, [cart.lines, tenant.id]);

  const clearDemoOrder = useCallback(() => setDemoOrder(null), []);

  const [placedOrder, setPlacedOrder] = useState<PlacedOrder | null>(null);
  // One idempotency key per cart: a retry after a dropped connection reuses it, a changed cart gets a new one.
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);

  const placeOrder = useCallback(async (input: { customerName: string; expectedGrandTotal: number }) => {
    const serviceMode = cart.serviceMode ?? tenant.serviceModes[0];
    if (!serviceMode) return { ok: false as const, error: { code: "channel_unavailable", message: "" } };
    const signature = cartSignature(serviceMode, cart.lines);
    if (attemptRef.current?.signature !== signature) attemptRef.current = { signature, key: crypto.randomUUID() };
    const result = await sendOrder(tenant.slug, {
      idempotencyKey: attemptRef.current.key,
      serviceMode,
      lines: cart.lines,
      customerName: input.customerName,
      expectedGrandTotal: input.expectedGrandTotal,
    });
    if (result.ok) {
      attemptRef.current = null;
      setPlacedOrder(result.value);
      setCart((current) => ({ ...current, lines: [] }));
      setLastAddedMenuItemId(null);
    }
    return result;
  }, [cart.lines, cart.serviceMode, tenant.serviceModes, tenant.slug]);

  const clearPlacedOrder = useCallback(() => setPlacedOrder(null), []);

  const copy = getOrderingCopy(locale);

  const value = useMemo(
    () => ({
      tenant, menu, entry, locale, copy, setLocale, cart, setServiceMode, addCartLine, quickAdd, quickRemove,
      lastAddedMenuItemId, clearLastAdded, updateLineQuantity, removeLine,
      toastMessage, showToast, dismissToast, demoOrder, completeDemoPayment, clearDemoOrder,
      placedOrder, placeOrder, clearPlacedOrder,
    }),
    [tenant, menu, entry, locale, copy, setLocale, cart, setServiceMode, addCartLine, quickAdd, quickRemove, lastAddedMenuItemId, clearLastAdded, updateLineQuantity, removeLine, toastMessage, showToast, dismissToast, demoOrder, completeDemoPayment, clearDemoOrder, placedOrder, placeOrder, clearPlacedOrder],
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
