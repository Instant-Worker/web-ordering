"use client";

import { Check, Minus, Plus } from "lucide-react";
import { formatIdr } from "@/lib/ordering/cart";
import { groupElementId, groupKey, optionMaxQty, type Selections } from "@/lib/ordering/customization";
import { guestRuleHint } from "@/lib/menu/selection-rule";
import type { OrderingCopy } from "@/lib/ordering/copy";
import type { ModifierGroup } from "@/types/ordering";

/*
 * A dish's customization groups on the item sheet, at every level (#364). An option with groups of its
 * own shows them right under it once picked, stepped in, so the guest finishes one choice before the
 * next group. Unpicking the option clears what was picked below it (`toggleOption`). An option Studio lets
 * be taken more than once gets its own "−" and "+" once picked, in a group that takes several (#447).
 */

type OnQty = (path: readonly string[], group: ModifierGroup, optionId: string, qty: number) => void;

export function CustomizationGroups({
  groups,
  path = [],
  selections,
  errors,
  copy,
  onToggle,
  onQty,
}: {
  groups: readonly ModifierGroup[];
  /** The options above these groups, outermost first; empty at level 1. */
  path?: readonly string[];
  selections: Selections;
  /** Messages by `groupKey`, from `validateModifierSelections`. */
  errors: Record<string, string>;
  copy: OrderingCopy;
  onToggle: (path: readonly string[], group: ModifierGroup, optionId: string) => void;
  onQty: OnQty;
}) {
  return (
    <>
      {groups.map((group) => (
        <Group key={group.id} group={group} path={path} selections={selections} errors={errors} copy={copy} onToggle={onToggle} onQty={onQty} />
      ))}
    </>
  );
}

function Group({
  group,
  path,
  selections,
  errors,
  copy,
  onToggle,
  onQty,
}: {
  group: ModifierGroup;
  path: readonly string[];
  selections: Selections;
  errors: Record<string, string>;
  copy: OrderingCopy;
  onToggle: (path: readonly string[], group: ModifierGroup, optionId: string) => void;
  onQty: OnQty;
}) {
  const key = groupKey(path, group.id);
  const elementId = groupElementId(key);
  const errorId = `error-${elementId.slice("modifier-".length)}`;
  const isSingleChoice = group.maxSelections === 1;
  const selected = selections[key] ?? [];
  const completed = selected.length >= group.minSelections;
  const nested = path.length > 0;

  return (
    <fieldset
      className={nested ? "modifier-group modifier-group--nested" : "modifier-group"}
      id={elementId}
      tabIndex={-1}
      aria-describedby={errors[key] ? errorId : undefined}
    >
      <legend className="sr-only">{group.name}</legend>
      <div className="modifier-group__heading">
        <div>
          <span className="modifier-group__title" aria-hidden="true">
            {group.name}
          </span>
          <p>{group.helperText || guestRuleHint(group.minSelections, group.maxSelections, copy)}</p>
        </div>
        {group.minSelections > 0 ? (
          <span className={completed ? "status-chip status-chip--complete" : "status-chip"}>
            {completed ? <Check size={14} aria-hidden="true" /> : null}
            {completed ? copy.done : copy.required}
          </span>
        ) : (
          <span className="status-chip status-chip--optional">{copy.optional}</span>
        )}
      </div>
      <div className="modifier-options">
        {group.modifierOptions.map((option) => {
          const checked = selected.includes(option.id);
          const children = checked ? option.modifierGroups : undefined;
          // How often this option may be taken here: its own maximum, within what the group takes.
          const most = isSingleChoice ? 1 : Math.min(optionMaxQty(option), group.maxSelections);
          const count = selected.filter((id) => id === option.id).length;
          return (
            <div className="modifier-option-row" key={option.id}>
              <label className="modifier-option">
                <span>
                  <strong>{option.name}</strong>
                  {option.priceDeltaRupiah > 0 ? <small>+ {formatIdr(option.priceDeltaRupiah)}</small> : null}
                  {most > 1 ? <small>{copy.optionUpTo(most)}</small> : null}
                </span>
                <input
                  type={isSingleChoice ? "radio" : "checkbox"}
                  name={isSingleChoice ? key : undefined}
                  checked={checked}
                  onChange={() => onToggle(path, group, option.id)}
                />
              </label>
              {checked && most > 1 ? (
                <div className="quantity-control quantity-control--compact modifier-option__qty">
                  <button type="button" onClick={() => onQty(path, group, option.id, count - 1)} disabled={count <= 1} aria-label={copy.optionFewer(option.name)}>
                    <Minus size={17} aria-hidden="true" />
                  </button>
                  {/* The count is read out each time it changes; the bare number is for the eye (#525 QA N2). */}
                  <span aria-live="polite" aria-atomic="true">
                    <span aria-hidden="true">{count}</span>
                    <span className="sr-only">{copy.optionCount(count, option.name)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onQty(path, group, option.id, count + 1)}
                    disabled={count >= optionMaxQty(option) || selected.length >= group.maxSelections}
                    aria-label={copy.optionMore(option.name)}
                  >
                    <Plus size={17} aria-hidden="true" />
                  </button>
                </div>
              ) : null}
              {children?.length ? (
                <div className="modifier-children" role="group" aria-label={copy.choicesFor(option.name)}>
                  <CustomizationGroups
                    groups={children}
                    path={[...path, option.id]}
                    selections={selections}
                    errors={errors}
                    copy={copy}
                    onToggle={onToggle}
                    onQty={onQty}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {errors[key] ? (
        <p className="field-error" id={errorId} role="alert">
          {selectionHint(group.minSelections, group.maxSelections, selected.length, copy)}
        </p>
      ) : null}
    </fieldset>
  );
}

function selectionHint(min: number, max: number, selectedCount: number, copy: OrderingCopy) {
  if (selectedCount > max) return max === 1 ? copy.chooseOne : copy.chooseAtMost(max);
  return min === 1 ? copy.chooseOne : copy.chooseAtLeast(min);
}
