"use client";

import { Minus, Plus, ShoppingBag, Trash2, UtensilsCrossed } from "lucide-react";
import { findPlainLine, formatIdr } from "@/lib/ordering/cart";
import type { MenuItem, MenuSnapshot, ServiceMode } from "@/types/ordering";
import { useOrder } from "./OrderProvider";
import { PreviewArtwork } from "./PreviewArtwork";

export function LanguageToggle() {
  const { locale, setLocale, copy } = useOrder();
  return (
    <button
      className="language-toggle"
      type="button"
      onClick={() => setLocale(locale === "id" ? "en" : "id")}
      aria-label={copy.switchLanguage}
    >
      <span className={locale === "id" ? "language-toggle__active" : undefined}>ID</span>
      <span className={locale === "en" ? "language-toggle__active" : undefined}>EN</span>
    </button>
  );
}

const serviceModeIcons: Record<ServiceMode, typeof ShoppingBag> = {
  DINE_IN: UtensilsCrossed,
  TAKEAWAY: ShoppingBag,
};

export function ServiceModeSwitch() {
  const { tenant, cart, setServiceMode, copy } = useOrder();
  if (tenant.serviceModes.length < 2) return null;

  return (
    <div className="service-switch" role="radiogroup" aria-label={copy.serviceModeLabel}>
      {tenant.serviceModes.map((serviceMode) => {
        const Icon = serviceModeIcons[serviceMode];
        return (
          <button
            key={serviceMode}
            type="button"
            role="radio"
            aria-checked={cart.serviceMode === serviceMode}
            aria-label={copy.serviceMode[serviceMode]}
            title={copy.serviceMode[serviceMode]}
            className={cart.serviceMode === serviceMode ? "service-switch__option service-switch__option--active" : "service-switch__option"}
            onClick={() => setServiceMode(serviceMode)}
          >
            <Icon size={17} aria-hidden="true" />
            <span aria-hidden="true">{copy.serviceModeShort[serviceMode]}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * The add button on a dish. Dishes without customizations go straight into the
 * cart and then show a stepper; dishes with customizations open their sheet.
 */
export function DishAddControl({
  menu,
  menuItem,
  onCustomize,
}: {
  menu: MenuSnapshot;
  menuItem: MenuItem;
  onCustomize: (menuItem: MenuItem) => void;
}) {
  const { cart, copy, quickAdd, quickRemove } = useOrder();
  if (!menuItem.available) return null;

  const needsChoices = menuItem.modifierGroups.length > 0;
  const plainLine = needsChoices ? undefined : findPlainLine(cart.lines, menuItem.id);

  if (plainLine) {
    const DecreaseIcon = plainLine.quantity === 1 ? Trash2 : Minus;
    return (
      <span className="dish-stepper">
        <button
          type="button"
          onClick={() => quickRemove(menuItem.id)}
          aria-label={`${plainLine.quantity === 1 ? copy.remove : copy.decrease}: ${menuItem.name}`}
        >
          <DecreaseIcon size={16} aria-hidden="true" />
        </button>
        <span aria-live="polite" aria-label={`${menuItem.name}, ${copy.quantity(plainLine.quantity)}`}>{plainLine.quantity}</span>
        <button type="button" onClick={() => quickAdd(menu, menuItem)} aria-label={`${copy.increase}: ${menuItem.name}`}>
          <Plus size={16} aria-hidden="true" />
        </button>
      </span>
    );
  }

  return (
    <button
      className={needsChoices ? "dish-add dish-add--choices" : "dish-add"}
      type="button"
      onClick={() => (needsChoices ? onCustomize(menuItem) : quickAdd(menu, menuItem))}
      aria-label={copy.addDish(menuItem.name)}
    >
      <Plus size={18} aria-hidden="true" />
      {needsChoices ? <span>{copy.customize}</span> : null}
    </button>
  );
}

export function PairingRail({
  menu,
  suggestions,
  onOpen,
  headingId,
}: {
  menu: MenuSnapshot;
  suggestions: MenuItem[];
  onOpen: (menuItem: MenuItem) => void;
  headingId: string;
}) {
  const { copy } = useOrder();
  if (!suggestions.length) return null;

  return (
    <section className="pairing-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{copy.pairingTitle}</h2>
      <div className="pairing-rail">
        {suggestions.map((menuItem) => (
          <article className="pairing-card" key={menuItem.id}>
            <button className="pairing-card__open" type="button" onClick={() => onOpen(menuItem)} aria-label={copy.openDish(menuItem.name)}>
              <PreviewArtwork menuItem={menuItem} variant="compact" />
            </button>
            <span className="pairing-card__copy">
              <strong>{menuItem.name}</strong>
              <small>{formatIdr(menuItem.priceRupiah)}</small>
            </span>
            <DishAddControl menu={menu} menuItem={menuItem} onCustomize={onOpen} />
          </article>
        ))}
      </div>
    </section>
  );
}
