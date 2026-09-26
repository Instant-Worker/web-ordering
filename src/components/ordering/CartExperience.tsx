"use client";

import { ArrowLeft, ClipboardList, MessageSquareText, Plus, ShoppingBag } from "lucide-react";
import { useState } from "react";
import { getMenuForTenant, getMenuItem } from "@/lib/catalog/fixture";
import { formatIdr, getCartLineTotal, getCartTotal } from "@/lib/ordering/cart";
import { getPairingSuggestions } from "@/lib/ordering/pairing";
import type { MenuItem } from "@/types/ordering";
import { ItemSheet } from "./ItemSheet";
import { LanguageToggle, PairingRail, ServiceModeChip } from "./OrderControls";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";
import { QuantityControl } from "./QuantityControl";
import { useMotionRouter } from "./RouteTransition";

export function CartExperience() {
  const router = useMotionRouter();
  const { tenant, cart, copy, updateLineQuantity } = useOrder();
  const [activeItem, setActiveItem] = useState<MenuItem | null>(null);
  const menu = getMenuForTenant(tenant.id);
  const total = getCartTotal(cart.lines);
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
              {cart.lines.map((line) => {
                const menuItem = getMenuItem(line.menuItemId);
                return (
                  <article className="cart-line" key={line.id}>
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
            <button className="cart-add-more" type="button" onClick={() => router.push(menuHref)}>
              <Plus size={18} aria-hidden="true" />
              {copy.addMore}
            </button>
          </>
        ) : (
          <div className="empty-state empty-state--cart">
            <ClipboardList size={27} aria-hidden="true" />
            <h2>{copy.emptyCartTitle}</h2>
            <p>{copy.emptyCartBody}</p>
            <button className="secondary-button" type="button" onClick={() => router.push(menuHref)}>
              {copy.browseMenu}
            </button>
          </div>
        )}
      </section>

      {menu ? <PairingRail menu={menu} suggestions={suggestions} onOpen={setActiveItem} headingId="cart-pairing-heading" /> : null}

      {cart.lines.length ? (
        <>
          <section className="cart-summary" aria-label={copy.orderSummary}>
            <div>
              <span>{copy.serviceModeLabel}</span>
              <ServiceModeChip />
            </div>
            <div>
              <span>{copy.subtotal}</span>
              <strong>{formatIdr(total)}</strong>
            </div>
            <p>{copy.taxNote}</p>
          </section>

          <div className="checkout-dock">
            <div className="checkout-dock__total">
              <span>{copy.total}</span>
              <strong>{formatIdr(total)}</strong>
            </div>
            <button className="primary-button" type="button" onClick={() => router.push(`/order/${tenant.slug}/checkout`)}>
              {copy.reviewPayment}
            </button>
          </div>
        </>
      ) : null}

      {activeItem && menu ? <ItemSheet key={activeItem.id} menu={menu} item={activeItem} onClose={() => setActiveItem(null)} /> : null}
    </div>
  );
}
