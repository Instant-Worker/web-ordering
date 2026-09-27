"use client";

import { ArrowLeft, MessageSquareText, Plus, ShoppingBag } from "lucide-react";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { getCartLineTotal, getCartQuantity, getCartTotal } from "@/lib/ordering/cart";
import { track } from "@/lib/telemetry/browser";
import { motionDuration } from "@/lib/motion";
import { getPairingSuggestions } from "@/lib/ordering/pairing";
import type { MenuItem } from "@/types/ordering";
import { ItemSheet } from "./ItemSheet";
import { AnimatedRupiah, prefersReducedMotion } from "./motion";
import { LanguageToggle, PairingRail, ServiceModeChip, StoreNotice } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";
import { QuantityControl } from "./QuantityControl";
import { useMotionRouter } from "./RouteTransition";

export function CartExperience() {
  const router = useMotionRouter();
  const { tenant, menu, cart, copy, updateLineQuantity, orderingBlock } = useOrder();
  const [activeItem, setActiveItem] = useState<MenuItem | null>(null);
  const [removingIds, setRemovingIds] = useState<string[]>([]);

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
    }, motionDuration.base);
  }
  const total = getCartTotal(cart.lines);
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
        </div>

        {cart.lines.length ? (
          <>
            <div className="cart-lines">
              {cart.lines.map((line, index) => {
                const menuItem = menu.menuItems.find((item) => item.id === line.menuItemId);
                return (
                  <article
                    className={removingIds.includes(line.id) ? "cart-line cart-line--removing" : "cart-line"}
                    key={line.id}
                    style={{ "--i": Math.min(index, 6) } as CSSProperties}
                  >
                    <div className="cart-line__top">
                      <div>
                        <h3>{line.menuItemName}</h3>
                        <p>
                          {line.selectedModifierOptions.length
                            ? line.selectedModifierOptions.map((option) => option.modifierOptionName).join(", ")
                            : copy.noChoices}
                        </p>
                      </div>
                      {menuItem?.hasDishPhoto ? <PreviewArtwork menuItem={menuItem} variant="compact" /> : null}
                    </div>
                    {line.note ? (
                      <p className="cart-line__note">
                        <MessageSquareText size={16} aria-hidden="true" />
                        {line.note}
                      </p>
                    ) : null}
                    <div className="cart-line__actions">
                      <strong><AnimatedRupiah value={getCartLineTotal(line)} /></strong>
                      <QuantityControl
                        compact
                        quantity={line.quantity}
                        onDecrease={() => changeQuantity(line.id, line.quantity - 1)}
                        onIncrease={() => changeQuantity(line.id, line.quantity + 1)}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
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

      {menu ? <PairingRail menu={menu} suggestions={suggestions} onOpen={openPairing} headingId="cart-pairing-heading" /> : null}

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
            <p>{copy.taxNote}</p>
          </section>
          <StoreNotice compact />

          <div className="checkout-dock">
            <div className="checkout-dock__total">
              <span>{copy.total}</span>
              <strong><AnimatedRupiah value={total} /></strong>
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
              {copy.reviewPayment}
            </button>
          </div>
        </>
      ) : null}

      {activeItem && menu ? <ItemSheet key={activeItem.id} menu={menu} item={activeItem} onClose={() => setActiveItem(null)} /> : null}
    </div>
  );
}
