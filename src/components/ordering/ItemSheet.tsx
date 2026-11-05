"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  dishRoom,
  formatIdr,
  resolveSelectedModifierOptions,
  validateModifierSelections,
} from "@/lib/ordering/cart";
import { choicesPriceRupiah, defaultSelections, groupElementId, groupKey, setOptionQty, shownGroups, toggleOption, type Selections } from "@/lib/ordering/customization";
import { motionDuration } from "@/lib/motion";
import { track } from "@/lib/telemetry/browser";
import type { MenuItem, MenuSnapshot, ModifierGroup } from "@/types/ordering";
import { CustomizationGroups } from "./CustomizationGroups";
import { DishPrice } from "./DishPrice";
import { PreviewArtwork } from "./PreviewArtwork";
import { QuantityControl } from "./QuantityControl";
import { flyToCart, useExit } from "./motion";
import { DishGallery } from "./DishGallery";
import { DishTagList } from "./DishTags";
import { NoteField } from "./NoteField";
import { currentFocus, restoreFocus, trapTab } from "./focus-trap";
import { useOrder } from "./OrderProvider";

export function ItemSheet({
  menu,
  item,
  onClose,
  playAnimation = false,
  gallery = false,
  inline = false,
}: {
  menu: MenuSnapshot;
  item: MenuItem;
  onClose: () => void;
  playAnimation?: boolean;
  /** The swipeable photo gallery of UI v2 (ORD2-12b); the classic sheet shows the cover photo only. */
  gallery?: boolean;
  /** Studio's preview: drawn in place, not a dialog; it takes no focus and adds nothing to a cart. */
  inline?: boolean;
}) {
  const { tenant, cart, copy, addCartLine, showToast, orderingBlock, entry } = useOrder();
  // What the store's maximum per dish (#216) leaves for this dish, counting every line already in the cart.
  const limit = entry.maxQtyPerItem;
  const room = dishRoom(cart.lines, item.id, limit);
  const notesAllowed = entry.itemNotes !== false;
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState("");
  // Picks by `groupKey`: a level-1 group's id, or the path of options above a deeper group (#364).
  // The sheet opens with what Studio marks "Langsung terpilih" already picked (#447).
  const [selectionsByGroup, setSelectionsByGroup] = useState<Selections>(() => defaultSelections(item.modifierGroups));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  // Set once the dish is in the cart: a second tap while the sheet slides away adds nothing (#376).
  const addedRef = useRef(false);

  const selectedModifierOptions = useMemo(
    () => resolveSelectedModifierOptions(item, selectionsByGroup),
    [item, selectionsByGroup],
  );
  const unitPrice = item.priceRupiah + choicesPriceRupiah(selectedModifierOptions);
  // A special price replaces the dish's own price per portion; customizations keep theirs (ADR-044).
  const promoSaving = item.available && item.promo?.priceRupiah != null ? item.priceRupiah - item.promo.priceRupiah : 0;

  const { closing, close } = useExit(onClose, motionDuration.base);
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  useEffect(() => {
    if (inline) return;
    // The "Lihat …" button that opened the sheet gets focus back when it closes (#377).
    const opener = currentFocus();
    closeButtonRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeRef.current();
      // aria-modal: Tab stays inside the sheet while it is open (#377).
      else trapTab(event, sheetRef.current);
    }

    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
      restoreFocus(opener);
    };
  }, [inline]);

  function selectOption(path: readonly string[], group: ModifierGroup, optionId: string) {
    const key = groupKey(path, group.id);
    const wasSelected = (selectionsByGroup[key] ?? []).includes(optionId);
    track("order.customization_selected", {
      dish_id: item.id,
      group_id: group.id,
      option_id: optionId,
      selected: group.maxSelections === 1 || !wasSelected,
      level: path.length + 1,
    });
    const next = toggleOption(selectionsByGroup, path, group, optionId);
    setSelectionsByGroup(next);
    // A message for this group goes; so does one for a group that is no longer shown.
    const shown = new Set(shownGroups(item.modifierGroups, next).map((entry) => entry.key));
    setErrors((current) => Object.fromEntries(Object.entries(current).filter(([k]) => k !== key && shown.has(k))));
  }

  /** The per-option "−" and "+" of an option Studio lets be taken more than once (#447). */
  function setOptionCount(path: readonly string[], group: ModifierGroup, optionId: string, qty: number) {
    const next = setOptionQty(selectionsByGroup, path, group, optionId, qty);
    if (next === selectionsByGroup) return;
    setSelectionsByGroup(next);
    const key = groupKey(path, group.id);
    setErrors((current) => Object.fromEntries(Object.entries(current).filter(([k]) => k !== key)));
  }

  function addItem(event: React.MouseEvent<HTMLButtonElement>) {
    if (addedRef.current || closing) return;
    const button = event.currentTarget;
    const nextErrors = validateModifierSelections(item, selectionsByGroup, copy);
    setErrors(nextErrors);

    const firstErrorGroupId = Object.keys(nextErrors)[0];
    if (firstErrorGroupId) {
      track("order.dish_add_blocked", { dish_id: item.id, missing_group_count: Object.values(nextErrors).filter(Boolean).length });
      document.getElementById(groupElementId(firstErrorGroupId))?.focus();
      return;
    }

    if (inline) return;
    addedRef.current = true;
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

  const sheet = (
      <section
        ref={sheetRef}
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
          {item.hasDishPhoto && gallery && item.images?.length ? (
            <DishGallery item={item} />
          ) : item.hasDishPhoto ? (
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

          <CustomizationGroups groups={item.modifierGroups} selections={selectionsByGroup} errors={errors} copy={copy} onToggle={selectOption} onQty={setOptionCount} />

          {/* No field when the store turned "Tamu boleh menulis catatan" off: the server would refuse the note. */}
          {notesAllowed ? <NoteField id="item-note" value={note} onChange={setNote} /> : null}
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
