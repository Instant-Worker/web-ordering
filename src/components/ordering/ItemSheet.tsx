"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  choicesTwin,
  dishRoom,
  formatIdr,
  resolveSelectedModifierOptions,
  selectionsOfLine,
  validateModifierSelections,
} from "@/lib/ordering/cart";
import { choicesPriceRupiah, defaultSelections, groupElementId, groupKey, setOptionQty, shownGroups, toggleOption, type Selections } from "@/lib/ordering/customization";
import { firstShortfall, optionsAlong, SHEET_LEVELS, stepOfGroup } from "@/lib/ordering/customization-v2";
import { motionDuration } from "@/lib/motion";
import { startSelections, type SheetStart } from "@/lib/ordering/kak-servi-dish";
import { track } from "@/lib/telemetry/browser";
import type { CartLine, MenuItem, MenuSnapshot, ModifierGroup, SelectedModifierOption } from "@/types/ordering";
import { GroupsV2, StepPanel, type CustomizationContext } from "./CustomizationV2";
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
  inline = false,
  editLine,
  onChoicesSaved,
  onAdded,
  markStoreDefaults = false,
  start,
}: {
  menu: MenuSnapshot;
  item: MenuItem;
  onClose: () => void;
  playAnimation?: boolean;
  /** Studio's preview: drawn in place, not a dialog; it takes no focus and adds nothing to a cart. */
  inline?: boolean;
  /** Cart "Ubah pilihan" (ORD2-12e): opens with this line's choices; saving replaces them and adds nothing. */
  editLine?: CartLine;
  /** With `editLine`: the id of the line that now holds the choices, which is another line when the two merged. */
  onChoicesSaved?: (lineId: string) => void;
  /** Kak Servi's chat (ROB-03b): told what went into the cart, to write it back in the conversation. */
  onAdded?: (added: { selected: SelectedModifierOption[]; unitPriceRupiah: number; quantity: number }) => void;
  /** Kak Servi's chat: marks the options Studio pre-picks, so the guest knows they are the store's, not their own. */
  markStoreDefaults?: boolean;
  /** Kak Servi's chat (#1106): the quantity and options the guest wrote, which the sheet opens with instead of 1 and the store's defaults. */
  start?: SheetStart;
}) {
  const { tenant, cart, copy, addCartLine, updateLineChoices, showToast, orderingBlock, entry } = useOrder();
  // What the store's maximum per dish (#216) leaves for this dish, counting every line already in the cart.
  const limit = entry.maxQtyPerItem;
  const room = dishRoom(cart.lines, item.id, limit, editLine?.id);
  const notesAllowed = entry.itemNotes !== false;
  const [quantity, setQuantity] = useState(editLine?.quantity ?? (start ? Math.max(1, Math.min(start.quantity, room)) : 1));
  const [note, setNote] = useState(() => (notesAllowed && start?.note ? start.note : ""));
  // Picks by `groupKey`: a level-1 group's id, or the path of options above a deeper group (#364).
  // The sheet opens with what Studio marks "Langsung terpilih" already picked (#447).
  const [selectionsByGroup, setSelectionsByGroup] = useState<Selections>(() => (editLine ? selectionsOfLine(editLine.selectedModifierOptions) : start ? startSelections(item.modifierGroups, start.options) : defaultSelections(item.modifierGroups)));
  const [errors, setErrors] = useState<Record<string, string>>({});
  // A tap a full group refused (ORD2-12d), the step the guest is in (level 4 and deeper), and which way it slid.
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [errorTick, setErrorTick] = useState(0);
  const [step, setStep] = useState<string[]>([]);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const scrollRef = useRef<HTMLDivElement>(null);
  const mainScroll = useRef(0);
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
  const stepBackRef = useRef<(() => void) | null>(null);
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
      // Escape closes the top layer only: a step goes back to the sheet, the sheet closes to what opened it.
      if (event.key === "Escape") (stepBackRef.current ?? closeRef.current)();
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
    const next = toggleOption(selectionsByGroup, path, group, optionId);
    track("order.customization_selected", {
      dish_id: item.id,
      group_id: group.id,
      option_id: optionId,
      selected: (next[key] ?? []).includes(optionId),
      level: path.length + 1,
    });
    // A full group refuses the tap and says why, in place, instead of doing nothing.
    setNotices((current) => {
      const rest = { ...current };
      delete rest[key];
      return next === selectionsByGroup ? { ...rest, [key]: copy.chooseAtMost(group.maxSelections) } : rest;
    });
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

  /** Moves to the group a rejected add names: its step if it is deep, then focus on it once it is drawn. */
  function showErrorV2(key: string) {
    setErrorTick((tick) => tick + 1);
    const target = stepOfGroup(key.split("/").slice(0, -1));
    if (target.join("/") !== step.join("/")) goToStep(target);
    focusLater(() => document.getElementById(groupElementId(key)));
  }

  /** Focus waits two frames: a step or a fold may still be mounting. */
  function focusLater(find: () => HTMLElement | null) {
    requestAnimationFrame(() => requestAnimationFrame(() => find()?.focus()));
  }

  function goToStep(next: string[]) {
    const deeper = next.length > step.length;
    if (!step.length && next.length) mainScroll.current = scrollRef.current?.scrollTop ?? 0;
    setDirection(deeper ? "forward" : "back");
    setStep(next);
    const restore = !next.length ? mainScroll.current : 0;
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: restore }));
  }

  function stepBack() {
    const left = step.join("/");
    goToStep(step.length > SHEET_LEVELS ? step.slice(0, -1) : []);
    focusLater(() => document.querySelector<HTMLElement>(`[data-step-key="${left}"]`));
  }

  /** "Selesai" in a step: back to where the guest came from, unless a group in it still needs picks. */
  function finishStep() {
    const prefix = `${step.join("/")}/`;
    const nextErrors = Object.fromEntries(Object.entries(validateModifierSelections(item, selectionsByGroup, copy)).filter(([key]) => key.startsWith(prefix)));
    const first = Object.keys(nextErrors)[0];
    if (!first) return stepBack();
    // Errors of groups outside this step stay as they are.
    setErrors((current) => ({ ...Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(prefix))), ...nextErrors }));
    showErrorV2(first);
  }

  function addItem(event: React.MouseEvent<HTMLButtonElement>) {
    if (addedRef.current || closing) return;
    const button = event.currentTarget;
    const nextErrors = validateModifierSelections(item, selectionsByGroup, copy);
    setErrors(nextErrors);

    const firstErrorGroupId = Object.keys(nextErrors)[0];
    if (firstErrorGroupId) {
      track("order.dish_add_blocked", { dish_id: item.id, missing_group_count: Object.values(nextErrors).filter(Boolean).length });
      showErrorV2(firstErrorGroupId);
      return;
    }

    if (inline) return;
    addedRef.current = true;
    if (editLine) {
      onChoicesSaved?.(choicesTwin(cart.lines, editLine.id, selectedModifierOptions)?.id ?? editLine.id);
      updateLineChoices(editLine.id, selectedModifierOptions);
      onAdded?.({ selected: selectedModifierOptions, unitPriceRupiah: unitPrice - promoSaving, quantity: editLine.quantity });
      close();
      return;
    }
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
    flyToCart(button, item.hasDishPhoto ? item.imageSrc : null);
    onAdded?.({ selected: selectedModifierOptions, unitPriceRupiah: unitPrice - promoSaving, quantity });
    close();
  }

  // What the add button still waits for, and the step on show (null when the menu no longer has it).
  const shortfall = firstShortfall(item.modifierGroups, selectionsByGroup);
  const stepOptions = step.length ? optionsAlong(item.modifierGroups, step) : null;
  const stepRoot = stepOptions?.at(-1);
  const stepShortfall = stepRoot ? firstShortfall(stepRoot.modifierGroups ?? [], selectionsByGroup, step) : null;
  const ctx: CustomizationContext = {
    selections: selectionsByGroup,
    errors,
    notices,
    errorTick,
    copy,
    markStoreDefaults,
    onToggle: selectOption,
    onQty: setOptionCount,
    onStep: (next) => goToStep(next),
  };
  const price = formatIdr((unitPrice - promoSaving) * quantity);
  useEffect(() => {
    stepBackRef.current = step.length ? stepBack : null;
  });

  const sheet = (
      <section
        ref={sheetRef}
        className={closing ? "item-sheet item-sheet--closing" : inline ? "item-sheet item-sheet--inline" : "item-sheet"}
        role={inline ? undefined : "dialog"}
        aria-modal={inline ? undefined : true}
        aria-labelledby={stepRoot ? "item-sheet-title item-step-title" : "item-sheet-title"}
      >
        <div className="item-sheet__scroll" ref={scrollRef}>
          {inline ? null : (
            <button ref={closeButtonRef} className="icon-button item-sheet__close" type="button" onClick={close} aria-label={copy.closeDish}>
              <X size={21} aria-hidden="true" />
            </button>
          )}
          {stepRoot ? (
            <>
              <h2 id="item-sheet-title" className="sr-only">
                {item.name}
              </h2>
              <StepPanel itemName={item.name} rootGroups={item.modifierGroups} step={step} direction={direction} ctx={ctx} onBack={stepBack} />
            </>
          ) : (
            <>
          {item.hasDishPhoto && item.images?.length ? (
            <DishGallery item={item} />
          ) : (
            <PreviewArtwork menuItem={item} variant="hero" playAnimation={playAnimation} illustrativeLabel={copy.illustrative} sampleLabel={copy.sampleImage} priority />
          )}
          <header className="item-sheet__header">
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

          <GroupsV2 groups={item.modifierGroups} ctx={ctx} />

          {/* No field when the store turned "Tamu boleh menulis catatan" off: the server would refuse the note. */}
          {notesAllowed && !editLine ? <NoteField id="item-note" value={note} onChange={setNote} /> : null}
            </>
          )}
        </div>

        {stepRoot ? (
          <footer className="item-sheet__footer item-sheet__footer--step">
            <button className="primary-button" type="button" onClick={finishStep} aria-disabled={stepShortfall ? true : undefined}>
              {stepShortfall ? copy.pickMoreIn(stepShortfall.need, stepShortfall.group.name) : copy.done}
            </button>
          </footer>
        ) : (
        <footer className={`${shortfall ? "item-sheet__footer item-sheet__footer--needs" : "item-sheet__footer"}${editLine ? " item-sheet__footer--edit" : ""}`}>
          {/* The reason replaces the price on the button, so the running total stays in view. */}
          {shortfall || editLine ? (
            <p className="item-sheet__total">
              <span>{copy.total}</span>
              <strong>{price}</strong>
            </p>
          ) : null}
          {!editLine && limit !== undefined && quantity >= room ? (
            <p className="qty-limit-note" id="item-qty-limit">
              {copy.qtyLimit(limit, item.name)}
            </p>
          ) : null}
          {/* Editing a cart line keeps its quantity; the cart's own "+" and "−" change it. */}
          {editLine ? null : (
            <QuantityControl
              quantity={quantity}
              allowRemove={false}
              max={Math.max(1, room)}
              limit={limit}
              dishName={item.name}
              onDecrease={() => setQuantity((current) => Math.max(1, current - 1))}
              onIncrease={() => setQuantity((current) => Math.min(current + 1, room))}
            />
          )}
          {/* Why the button is off: the same sentence the menu's notice uses, so the guest is never left with a bare label (#1184). */}
          {orderingBlock && item.available ? (
            <p className="qty-limit-note" id="item-block-note" role="status">
              {copy.storeNotice[orderingBlock].title}. {copy.storeNotice[orderingBlock].body}
            </p>
          ) : null}
          <button
            className="primary-button"
            type="button"
            onClick={addItem}
            disabled={!item.available || Boolean(orderingBlock) || (!editLine && quantity > room)}
            // Still tappable while a group needs picks: the tap shows which one.
            aria-disabled={shortfall && item.available && !orderingBlock ? true : undefined}
            aria-describedby={orderingBlock && item.available ? "item-block-note" : !editLine && limit !== undefined && quantity >= room ? "item-qty-limit" : undefined}
          >
            {!item.available
              ? copy.soldOutButton
              : orderingBlock
                ? copy.notTakingOrders
                : shortfall
                  ? copy.pickMoreIn(shortfall.need, shortfall.group.name)
                  : editLine
                    ? copy.saveChanges
                    : copy.addToCart(price)}
          </button>
        </footer>
        )}
      </section>
  );
  if (inline) return sheet;
  return (
    <div className={closing ? "sheet-backdrop sheet-backdrop--closing" : "sheet-backdrop"} onMouseDown={(event) => event.target === event.currentTarget && close()}>
      {sheet}
    </div>
  );
}
