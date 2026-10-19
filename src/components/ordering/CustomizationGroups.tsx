"use client";

import { Check } from "lucide-react";
import { formatIdr } from "@/lib/ordering/cart";
import { groupElementId, groupKey, type Selections } from "@/lib/ordering/customization";
import { guestRuleHint } from "@/lib/menu/selection-rule";
import type { OrderingCopy } from "@/lib/ordering/copy";
import type { ModifierGroup } from "@/types/ordering";

/*
 * A dish's customization groups on the item sheet, at every level (#364). An option with groups of its
 * own shows them right under it once picked, stepped in, so the guest finishes one choice before the
 * next group. Unpicking the option clears what was picked below it (`toggleOption`).
 */

export function CustomizationGroups({
  groups,
  path = [],
  selections,
  errors,
  copy,
  onToggle,
}: {
  groups: readonly ModifierGroup[];
  /** The options above these groups, outermost first; empty at level 1. */
  path?: readonly string[];
  selections: Selections;
  /** Messages by `groupKey`, from `validateModifierSelections`. */
  errors: Record<string, string>;
  copy: OrderingCopy;
  onToggle: (path: readonly string[], group: ModifierGroup, optionId: string) => void;
}) {
  return (
    <>
      {groups.map((group) => (
        <Group key={group.id} group={group} path={path} selections={selections} errors={errors} copy={copy} onToggle={onToggle} />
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
}: {
  group: ModifierGroup;
  path: readonly string[];
  selections: Selections;
  errors: Record<string, string>;
  copy: OrderingCopy;
  onToggle: (path: readonly string[], group: ModifierGroup, optionId: string) => void;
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
      <div className="modifier-group__heading">
        <div>
          <legend>{group.name}</legend>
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
          return (
            <div className="modifier-option-row" key={option.id}>
              <label className="modifier-option">
                <span>
                  <strong>{option.name}</strong>
                  {option.priceDeltaRupiah > 0 ? <small>+ {formatIdr(option.priceDeltaRupiah)}</small> : null}
                </span>
                <input
                  type={isSingleChoice ? "radio" : "checkbox"}
                  name={isSingleChoice ? key : undefined}
                  checked={checked}
                  onChange={() => onToggle(path, group, option.id)}
                />
              </label>
              {children?.length ? (
                <div className="modifier-children" role="group" aria-label={copy.choicesFor(option.name)}>
                  <CustomizationGroups
                    groups={children}
                    path={[...path, option.id]}
                    selections={selections}
                    errors={errors}
                    copy={copy}
                    onToggle={onToggle}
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
