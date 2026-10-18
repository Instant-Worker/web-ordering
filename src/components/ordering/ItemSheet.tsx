"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import {
  dishRoom,
  formatIdr,
  resolveSelectedModifierOptions,
  validateModifierSelections,
} from "@/lib/ordering/cart";
import { guestRuleHint } from "@/lib/menu/selection-rule";
import { motionDuration } from "@/lib/motion";
import { track } from "@/lib/telemetry/browser";
import type { MenuItem, MenuSnapshot } from "@/types/ordering";
import { DishPrice } from "./DishPrice";
import { PreviewArtwork } from "./PreviewArtwork";
import { QuantityControl } from "./QuantityControl";
import { flyToCart, useExit } from "./motion";
import { DishTagList } from "./DishTags";
import { useOrder } from "./OrderProvider";

export function ItemSheet({
  menu,
  item,
  onClose,
  playAnimation = false,
  inline = false,
}: {
  menu: MenuSnapshot;
  item: MenuItem;
  onClose: () => void;
  playAnimation?: boolean;
  /** Studio's preview: drawn in place, not a dialog; it takes no focus and adds nothing to a cart. */
  inline?: boolean;
}) {
  const { tenant, cart, copy, addCartLine, showToast, orderingBlock, entry } = useOrder();
  // What the store's maximum per dish (#216) leaves for this dish, counting every line already in the cart.
  const limit = entry.maxQtyPerItem;
  const room = dishRoom(cart.lines, item.id, limit);
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState("");
  const [selectionsByGroup, setSelectionsByGroup] = useState<Record<string, string[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const selectedModifierOptions = useMemo(
    () => resolveSelectedModifierOptions(item, selectionsByGroup),
    [item, selectionsByGroup],
  );
  const unitPrice =
    item.priceRupiah +
    selectedModifierOptions.reduce((total, option) => total + option.priceDeltaRupiah, 0);
  // A special price replaces the dish's own price per portion; customizations keep theirs (ADR-044).
  const promoSaving = item.available && item.promo?.priceRupiah != null ? item.priceRupiah - item.promo.priceRupiah : 0;

  const { closing, close } = useExit(onClose, motionDuration.base);
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  useEffect(() => {
    if (inline) return;
    closeButtonRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") closeRef.current();
    }

    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [inline]);

  function selectOption(groupId: string, optionId: string, maxSelections: number) {
    const wasSelected = (selectionsByGroup[groupId] ?? []).includes(optionId);
    track("order.customization_selected", {
      dish_id: item.id,
      group_id: groupId,
      option_id: optionId,
      selected: maxSelections === 1 || !wasSelected,
    });
    setSelectionsByGroup((current) => {
      const selected = current[groupId] ?? [];
      if (maxSelections === 1) return { ...current, [groupId]: [optionId] };
      if (selected.includes(optionId)) {
        return { ...current, [groupId]: selected.filter((id) => id !== optionId) };
      }
      if (selected.length >= maxSelections) return current;
      return { ...current, [groupId]: [...selected, optionId] };
    });
    setErrors((current) => ({ ...current, [groupId]: "" }));
  }

  function addItem(event: React.MouseEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    const nextErrors = validateModifierSelections(item, selectionsByGroup, copy);
    setErrors(nextErrors);

    const firstErrorGroupId = Object.keys(nextErrors)[0];
    if (firstErrorGroupId) {
      track("order.dish_add_blocked", { dish_id: item.id, missing_group_count: Object.values(nextErrors).filter(Boolean).length });
      document.getElementById(`modifier-${firstErrorGroupId}`)?.focus();
      return;
    }

    if (inline) return;
    addCartLine({
      tenantId: tenant.id,
      menuSnapshotId: menu.id,
      menuItemId: item.id,
      menuItemName: item.name,
      basePriceRupiah: item.priceRupiah,
      quantity,
      selectedModifierOptions,
      note: note.trim(),
    });
    showToast(copy.addedToCart(item.name));
    flyToCart(button, item.imageSrc);
    close();
  }

  function selectionHint(min: number, max: number, selectedCount: number) {
    if (selectedCount > max) return max === 1 ? copy.chooseOne : copy.chooseAtMost(max);
    return min === 1 ? copy.chooseOne : copy.chooseAtLeast(min);
  }

  const sheet = (
      <section
        className={closing ? "item-sheet item-sheet--closing" : inline ? "item-sheet item-sheet--inline" : "item-sheet"}
        role={inline ? undefined : "dialog"}
        aria-modal={inline ? undefined : true}
        aria-labelledby="item-sheet-title"
      >
        <div className="item-sheet__scroll">
          {inline ? null : (
            <button ref={closeButtonRef} className="icon-button item-sheet__close" type="button" onClick={close} aria-label={copy.closeDish}>
              <X size={21} aria-hidden="true" />
            </button>
          )}
          {item.hasDishPhoto ? (
            <PreviewArtwork menuItem={item} variant="hero" playAnimation={playAnimation} illustrativeLabel={copy.illustrative} priority />
          ) : null}
          <header className={item.hasDishPhoto ? "item-sheet__header" : "item-sheet__header item-sheet__header--plain"}>
            {!item.available ? (
              <span className="dish-tag dish-tag--sold-out">{copy.soldOut}</span>
            ) : item.stockLabel ? (
              <span className="dish-tag">{copy.limitedStock}</span>
            ) : null}
            <h2 id="item-sheet-title">{item.name}</h2>
            <DishTagList menu={menu} menuItem={item} />
            <p>
              <DishPrice menuItem={item} />
            </p>
          </header>

          {item.description ? <p className="item-sheet__description">{item.description}</p> : null}

          {item.modifierGroups.map((modifierGroup) => {
            const isSingleChoice = modifierGroup.maxSelections === 1;
            const selected = selectionsByGroup[modifierGroup.id] ?? [];
            const completed = selected.length >= modifierGroup.minSelections;
            return (
              <fieldset
                className="modifier-group"
                id={`modifier-${modifierGroup.id}`}
                key={modifierGroup.id}
                tabIndex={-1}
                aria-describedby={errors[modifierGroup.id] ? `error-${modifierGroup.id}` : undefined}
              >
                <div className="modifier-group__heading">
                  <div>
                    <legend>{modifierGroup.name}</legend>
                    <p>{modifierGroup.helperText || guestRuleHint(modifierGroup.minSelections, modifierGroup.maxSelections, copy)}</p>
                  </div>
                  {modifierGroup.minSelections > 0 ? (
                    <span className={completed ? "status-chip status-chip--complete" : "status-chip"}>
                      {completed ? <Check size={14} aria-hidden="true" /> : null}
                      {completed ? copy.done : copy.required}
                    </span>
                  ) : (
                    <span className="status-chip status-chip--optional">{copy.optional}</span>
                  )}
                </div>
                <div className="modifier-options">
                  {modifierGroup.modifierOptions.map((modifierOption) => (
                    <label className="modifier-option" key={modifierOption.id}>
                      <span>
                        <strong>{modifierOption.name}</strong>
                        {modifierOption.priceDeltaRupiah > 0 ? (
                          <small>+ {formatIdr(modifierOption.priceDeltaRupiah)}</small>
                        ) : null}
                      </span>
                      <input
                        type={isSingleChoice ? "radio" : "checkbox"}
                        name={isSingleChoice ? modifierGroup.id : undefined}
                        checked={selected.includes(modifierOption.id)}
                        onChange={() =>
                          selectOption(
                            modifierGroup.id,
                            modifierOption.id,
                            modifierGroup.maxSelections,
                          )
                        }
                      />
                    </label>
                  ))}
                </div>
                {errors[modifierGroup.id] ? (
                  <p className="field-error" id={`error-${modifierGroup.id}`} role="alert">
                    {selectionHint(modifierGroup.minSelections, modifierGroup.maxSelections, selected.length)}
                  </p>
                ) : null}
              </fieldset>
            );
          })}

          <div className="note-field">
            <label htmlFor="item-note">{copy.noteLabel}</label>
            <textarea
              id="item-note"
              value={note}
              maxLength={200}
              onChange={(event) => setNote(event.target.value)}
              placeholder={copy.notePlaceholder}
            />
            <span>{note.length}/200</span>
          </div>
        </div>

        <footer className="item-sheet__footer">
          {limit !== undefined && quantity >= room ? (
            <p className="qty-limit-note" id="item-qty-limit">
              {copy.qtyLimit(limit, item.name)}
            </p>
          ) : null}
          <QuantityControl
            quantity={quantity}
            allowRemove={false}
            max={Math.max(1, room)}
            limit={limit}
            dishName={item.name}
            onDecrease={() => setQuantity((current) => Math.max(1, current - 1))}
            onIncrease={() => setQuantity((current) => Math.min(current + 1, room))}
          />
          <button
            className="primary-button"
            type="button"
            onClick={addItem}
            disabled={!item.available || Boolean(orderingBlock) || quantity > room}
            aria-describedby={limit !== undefined && quantity >= room ? "item-qty-limit" : undefined}
          >
            {!item.available ? copy.soldOutButton : orderingBlock ? copy.notTakingOrders : copy.addToCart(formatIdr((unitPrice - promoSaving) * quantity))}
          </button>
        </footer>
      </section>
  );
  if (inline) return sheet;
  return (
    <div className={closing ? "sheet-backdrop sheet-backdrop--closing" : "sheet-backdrop"} onMouseDown={(event) => event.target === event.currentTarget && close()}>
      {sheet}
    </div>
  );
}
