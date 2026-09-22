"use client";

import { ArrowLeft, ClipboardList, MessageSquareText, ShoppingBag } from "lucide-react";
import { useState } from "react";
import { getMenuForTenant, getMenuItem } from "@/lib/catalog/fixture";
import { formatIdr, getCartLineTotal, getCartTotal } from "@/lib/ordering/cart";
import type { MenuItem } from "@/types/ordering";
import { ItemSheet } from "./ItemSheet";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";
import { QuantityControl } from "./QuantityControl";
import { useMotionRouter } from "./RouteTransition";

function serviceModeLabel(serviceMode: "DINE_IN" | "TAKEAWAY" | null) {
  if (serviceMode === "DINE_IN") return "Dine in";
  if (serviceMode === "TAKEAWAY") return "Takeaway";
  return "Not selected";
}

export function CartExperience() {
  const router = useMotionRouter();
  const { tenant, cart, updateLineQuantity } = useOrder();
  const [activeItem, setActiveItem] = useState<MenuItem | null>(null);
  const menu = getMenuForTenant(tenant.id);
  const total = getCartTotal(cart.lines);
  const suggestions = menu?.menuItems.filter((menuItem) => !cart.lines.some((line) => line.menuItemId === menuItem.id)).slice(0, 3) ?? [];

  return (
    <div className="cart-screen">
      <header className="page-header">
        <button className="icon-button icon-button--plain" type="button" onClick={() => router.back()} aria-label="Back to menu">
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
        <h1>Your cart</h1>
        <span className="page-header__spacer" />
      </header>

      {suggestions.length ? (
        <section className="suggestion-section" aria-labelledby="suggestion-heading">
          <div className="section-heading section-heading--compact">
            <h2 id="suggestion-heading">Add another sample item</h2>
          </div>
          <div className="suggestion-rail">
            {suggestions.map((menuItem) => (
              <button className="suggestion-card" key={menuItem.id} type="button" onClick={() => setActiveItem(menuItem)}>
                <PreviewArtwork menuItem={menuItem} compact />
                <span>
                  <strong>{menuItem.name}</strong>
                  <small>{formatIdr(menuItem.priceRupiah)}</small>
                </span>
                <span className="suggestion-card__add" aria-hidden="true">+</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <section className="cart-paper" aria-labelledby="my-order-heading">
        <div className="cart-paper__heading">
          <ShoppingBag size={23} aria-hidden="true" />
          <h2 id="my-order-heading">My order</h2>
        </div>

        {cart.lines.length ? (
          <div className="cart-lines">
            {cart.lines.map((line) => {
              const menuItem = getMenuItem(line.menuItemId);
              return (
                <article className="cart-line" key={line.id}>
                  <div className="cart-line__top">
                    <div>
                      <h3>{line.menuItemName}</h3>
                      {line.selectedModifierOptions.length ? (
                        <p>{line.selectedModifierOptions.map((option) => option.modifierOptionName).join(", ")}</p>
                      ) : (
                        <p>No choices added</p>
                      )}
                    </div>
                    {menuItem ? <PreviewArtwork menuItem={menuItem} compact /> : null}
                  </div>
                  {line.note ? (
                    <p className="cart-line__note">
                      <MessageSquareText size={16} aria-hidden="true" />
                      {line.note}
                    </p>
                  ) : null}
                  <div className="cart-line__actions">
                    <strong>{formatIdr(getCartLineTotal(line))}</strong>
                    <QuantityControl
                      compact
                      quantity={line.quantity}
                      onDecrease={() => updateLineQuantity(line.id, line.quantity - 1)}
                      onIncrease={() => updateLineQuantity(line.id, line.quantity + 1)}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="empty-state empty-state--cart">
            <ClipboardList size={27} aria-hidden="true" />
            <h2>Your cart is empty</h2>
            <p>Add a sample item to test the flow.</p>
            <button className="secondary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/menu`)}>
              Browse menu
            </button>
          </div>
        )}
      </section>

      {cart.lines.length ? (
        <>
          <section className="cart-summary" aria-label="Cart summary">
            <div>
              <span>Service</span>
              <button type="button" onClick={() => router.push(`/order/${tenant.slug}/service`)}>
                {serviceModeLabel(cart.serviceMode)} · Change
              </button>
            </div>
            <div>
              <span>Subtotal</span>
              <strong>{formatIdr(total)}</strong>
            </div>
            <div className="cart-summary__total">
              <span>Total</span>
              <strong>{formatIdr(total)}</strong>
            </div>
            <p>Taxes and service charges will come from the connected POS quote.</p>
          </section>

          <div className="checkout-dock">
            <div className="checkout-dock__total">
              <span>Total</span>
              <strong>{formatIdr(total)}</strong>
            </div>
            <button className="primary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/checkout`)}>
              Review payment
            </button>
          </div>
        </>
      ) : null}

      {activeItem ? <ItemSheet key={activeItem.id} item={activeItem} onClose={() => setActiveItem(null)} /> : null}
    </div>
  );
}
