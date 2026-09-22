"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getCartTotal } from "@/lib/ordering/cart";
import { createDemoOrder } from "@/lib/ordering/demo-payment";
import type { CartLine, CartState, DemoOrder, PaymentChannel, ServiceMode, TenantConfig } from "@/types/ordering";

interface OrderContextValue {
  tenant: TenantConfig;
  cart: CartState;
  setServiceMode: (serviceMode: ServiceMode) => void;
  addCartLine: (line: Omit<CartLine, "id">) => void;
  updateLineQuantity: (lineId: string, quantity: number) => void;
  removeLine: (lineId: string) => void;
  toastMessage: string | null;
  showToast: (message: string) => void;
  dismissToast: () => void;
  demoOrder: DemoOrder | null;
  completeDemoPayment: (paymentChannel: PaymentChannel) => DemoOrder | null;
  clearDemoOrder: () => void;
}

const OrderContext = createContext<OrderContextValue | null>(null);

export function OrderProvider({
  tenant,
  children,
}: {
  tenant: TenantConfig;
  children: ReactNode;
}) {
  const [cart, setCart] = useState<CartState>({
    tenantId: tenant.id,
    serviceMode: null,
    lines: [],
  });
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
        lines: [...current.lines, { ...line, id: crypto.randomUUID() }],
      };
    });
  }, []);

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
    return nextDemoOrder;
  }, [cart.lines, tenant.id]);

  const clearDemoOrder = useCallback(() => setDemoOrder(null), []);

  const value = useMemo(
    () => ({
      tenant, cart, setServiceMode, addCartLine, updateLineQuantity, removeLine,
      toastMessage, showToast, dismissToast, demoOrder, completeDemoPayment, clearDemoOrder,
    }),
    [tenant, cart, setServiceMode, addCartLine, updateLineQuantity, removeLine, toastMessage, showToast, dismissToast, demoOrder, completeDemoPayment, clearDemoOrder],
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
