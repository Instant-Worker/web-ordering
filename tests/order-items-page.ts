import { createElement } from "react";
import { getCartLineTotal } from "@/lib/ordering/cart";
import { OrderItems } from "@/components/ordering/OrderItems";
import { useOrder } from "@/components/ordering/OrderProvider";

/** The order's lines as the guest's one page shows them, priced by the cart's own prices (no quote), for the DOM tests. */
export function OrderItemsPage() {
  const { cart } = useOrder();
  return createElement(OrderItems, { linePrices: { totals: cart.lines.map(getCartLineTotal), changed: false }, priceNoticeShown: false });
}
