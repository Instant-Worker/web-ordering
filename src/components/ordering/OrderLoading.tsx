"use client";

import { ServingLoader } from "@/components/motion/ServingLoader";
import { useOrder } from "./OrderProvider";

/** Shown while a guest page loads: the dish is being brought out under its lid, in the merchant's colours. */
export function OrderLoading() {
  const { copy } = useOrder();
  return <ServingLoader scene="cloche" size="lg" label={copy.preparingMenu} className="order-loading" />;
}
