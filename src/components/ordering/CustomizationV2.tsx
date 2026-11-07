"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { formatIdr } from "@/lib/ordering/cart";
import { groupElementId, groupKey, optionMaxQty, type Selections } from "@/lib/ordering/customization";
import { childMode, firstShortfall, optionLayout, optionsAlong, pickedBelow, stepPosition, unitsIn } from "@/lib/ordering/customization-v2";
import { guestRuleHint } from "@/lib/menu/selection-rule";
import { motionV2, prefersReducedMotion } from "@/lib/motion";
import type { OrderingCopy } from "@/lib/ordering/copy";
import type { ModifierGroup, ModifierOption } from "@/types/ordering";
import { optionArtOf } from "@/lib/menu/art-kind";
import { DefaultArt } from "./DefaultArt";

/*
 * The customization groups of UI v2 (ORD2-12d, Figcraft board 12d). Levels 1 and 2 are folds on the sheet,
 * level 3 sits inline, and level 4 and deeper open as steps ("Langkah 2 dari 3") with a way back. The picks
 * are the same `Selections` as the classic sheet; the page only mirrors the rules, and the server checks
 * every level again against the menu (buildOrderLines).
 */

export interface CustomizationContext {
  selections: Selections;
  /** Messages by `groupKey` from `validateModifierSelections`. */
  errors: Record<string, string>;
  /** A tap the group refused (it is full), by `groupKey`. */
  notices: Record<string, string>;
  /** Bumped on every rejected add, so the message plays its shake again. */
  errorTick: number;
  copy: OrderingCopy;
  /** Kak Servi's chat: names the options Studio pre-picks "Pilihan toko". */
  markStoreDefaults?: boolean;
  onToggle: (path: readonly string[], group: ModifierGroup, optionId: string) => void;
  onQty: (path: readonly string[], group: ModifierGroup, optionId: string, qty: number) => void;
  onStep: (path: string[]) => void;
}

export function GroupsV2({ groups, path = [], ctx }: { groups: readonly ModifierGroup[]; path?: readonly string[]; ctx: CustomizationContext }) {
  return (
    <>
      {groups.map((group, index) => (
        <GroupV2 key={group.id} group={group} path={path} ctx={ctx} index={index} />
      ))}
    </>
  );
}

function GroupV2({ group, path, ctx, index }: { group: ModifierGroup; path: readonly string[]; ctx: CustomizationContext; index: number }) {
  const { copy, selections, errors, notices } = ctx;
  const key = groupKey(path, group.id);
  const elementId = groupElementId(key);
  const messageId = `message-${elementId.slice("modifier-".length)}`;
  const single = group.maxSelections === 1;
  const units = unitsIn(selections, key);
  const complete = units >= group.minSelections;
  const layout = optionLayout(group);
  const level = path.length + 1;
  const error = errors[key];
  const message = error ? hintFor(group, units, copy) : notices[key];
  const picked = group.modifierOptions.filter((option) => (selections[key] ?? []).includes(option.id));

  return (
    <fieldset
      className="v2-group"
      id={elementId}
      tabIndex={-1}
      data-level={level}
      aria-describedby={message ? messageId : undefined}
      style={{ "--i": Math.min(index, 4) } as React.CSSProperties}
    >
      {/* The legend must be the fieldset's own child to name the group; the visible title sits in the heading row. */}
      <legend className="sr-only">{group.name}</legend>
      <div className="v2-group__heading">
        <div>
          <span className="v2-group__title" aria-hidden="true">
            {group.name}
          </span>
          <p>{group.helperText || guestRuleHint(group.minSelections, group.maxSelections, copy)}</p>
        </div>
        {group.minSelections > 0 ? (
          <span className={complete ? "status-chip status-chip--complete" : "status-chip"}>
            {complete ? <Check size={14} aria-hidden="true" /> : null}
            {complete ? copy.done : copy.required}
          </span>
        ) : (
          <span className="status-chip status-chip--optional">{copy.optional}</span>
        )}
      </div>
      {single ? null : (
        <p className="v2-group__count" data-full={units >= group.maxSelections} aria-live="polite" aria-atomic="true">
          {copy.pickedOf(units, group.maxSelections)}
        </p>
      )}
      <div className={layout === "tiles" ? "v2-tiles" : "v2-options"}>
        {group.modifierOptions.map((option) => (
          <OptionItem key={option.id} option={option} group={group} path={path} layout={layout} ctx={ctx} />
        ))}
      </div>
      {/* Under tiles the groups of a picked option span the whole width, below the grid. */}
      {layout === "tiles" ? group.modifierOptions.map((option) => <Below key={option.id} option={option} open={picked.includes(option)} path={path} ctx={ctx} />) : null}
      {message ? (
        <p key={error ? ctx.errorTick : "notice"} className={error ? "v2-group__message v2-group__message--error" : "v2-group__message"} id={messageId} role={error ? "alert" : "status"}>
          {message}
        </p>
      ) : null}
    </fieldset>
  );
}

function hintFor(group: ModifierGroup, units: number, copy: OrderingCopy) {
  if (units > group.maxSelections) return group.maxSelections === 1 ? copy.chooseOne : copy.chooseAtMost(group.maxSelections);
  return group.minSelections === group.maxSelections ? copy.chooseExactly(group.minSelections) : group.minSelections === 1 ? copy.chooseOne : copy.chooseAtLeast(group.minSelections);
}

function OptionItem({ option, group, path, layout, ctx }: { option: ModifierOption; group: ModifierGroup; path: readonly string[]; layout: ReturnType<typeof optionLayout>; ctx: CustomizationContext }) {
  const { copy, selections } = ctx;
  const key = groupKey(path, group.id);
  const single = group.maxSelections === 1;
  const picks = selections[key] ?? [];
  const checked = picks.includes(option.id);
  const count = picks.filter((id) => id === option.id).length;
  // How often this option may be taken here: its own maximum, within what the group takes.
  const most = single ? 1 : Math.min(optionMaxQty(option), group.maxSelections);
  const clearable = single && group.minSelections === 0;
  const tile = layout === "tiles";

  const pick = (
    <label className={tile ? "v2-tile__pick" : "v2-option"}>
      {layout === "rows" ? null : <OptionMedia option={option} large={tile} />}
      <span className="v2-option__text">
        <strong>{option.name}</strong>
        {option.priceDeltaRupiah > 0 ? <small>+ {formatIdr(option.priceDeltaRupiah)}</small> : null}
        {most > 1 ? <small>{copy.optionUpTo(most)}</small> : null}
        {ctx.markStoreDefaults && option.isDefault ? <small>{copy.storeDefault}</small> : null}
      </span>
      <input
        type={single ? "radio" : "checkbox"}
        name={single ? groupKey(path, group.id) : undefined}
        checked={checked}
        onChange={() => ctx.onToggle(path, group, option.id)}
        // A picked radio fires no change when tapped again; an optional one-pick group clears on that tap.
        onClick={() => {
          if (clearable && checked) ctx.onToggle(path, group, option.id);
        }}
      />
    </label>
  );
  const stepper =
    checked && most > 1 ? (
      <div className="v2-stepper" role="group" aria-label={option.name}>
        <button type="button" onClick={() => ctx.onQty(path, group, option.id, count - 1)} disabled={count <= 1} aria-label={copy.optionFewer(option.name)}>
          <Minus size={17} aria-hidden="true" />
        </button>
        {/* The count is read out each time it changes; the bare number is for the eye. */}
        <span aria-live="polite" aria-atomic="true">
          <span aria-hidden="true">{count}</span>
          <span className="sr-only">{copy.optionCount(count, option.name)}</span>
        </span>
        <button
          type="button"
          onClick={() => ctx.onQty(path, group, option.id, count + 1)}
          disabled={count >= optionMaxQty(option) || picks.length >= group.maxSelections}
          aria-label={copy.optionMore(option.name)}
        >
          <Plus size={17} aria-hidden="true" />
        </button>
      </div>
    ) : null;

  if (tile) {
    return (
      <div className="v2-tile" data-checked={checked}>
        {pick}
        {stepper}
      </div>
    );
  }
  return (
    <div className="v2-option-row" data-checked={checked}>
      {pick}
      {stepper}
      <Below option={option} open={checked} path={path} ctx={ctx} />
    </div>
  );
}

/** The groups under a picked option: a fold at level 2, inline at level 3, a step row from level 4. */
function Below({ option, open, path, ctx }: { option: ModifierOption; open: boolean; path: readonly string[]; ctx: CustomizationContext }) {
  const groups = option.modifierGroups;
  if (!groups?.length) return null;
  const childPath = [...path, option.id];
  const mode = childMode(path.length + 2);
  if (mode === "step") return open ? <StepEntry option={option} groups={groups} path={path} ctx={ctx} /> : null;
  return <Children option={option} open={open} groups={groups} childPath={childPath} fold={mode === "fold"} ctx={ctx} />;
}

function Children({ option, open, groups, childPath, fold, ctx }: { option: ModifierOption; open: boolean; groups: ModifierGroup[]; childPath: string[]; fold: boolean; ctx: CustomizationContext }) {
  const [collapsed, setCollapsed] = useState(false);
  const prefix = `${childPath.join("/")}/`;
  // A message inside a closed fold is shown under its toggle instead.
  const hasMessage = Object.keys(ctx.errors).some((key) => key.startsWith(prefix));
  const expanded = open && !collapsed;
  // A new attempt to add reopens a fold the guest closed, so the focus can land on what is missing.
  const [seenTick, setSeenTick] = useState(ctx.errorTick);
  if (seenTick !== ctx.errorTick) {
    setSeenTick(ctx.errorTick);
    if (collapsed && hasMessage) setCollapsed(false);
  }
  const foldedError = open && collapsed ? Object.entries(ctx.errors).find(([key]) => key.startsWith(prefix))?.[1] : undefined;
  return (
    <div className="v2-children" data-fold={fold}>
      {fold && open ? (
        <button type="button" className="v2-children__toggle" aria-expanded={expanded} onClick={() => setCollapsed((current) => !current)}>
          <span>{ctx.copy.choicesFor(option.name)}</span>
          <ChevronDown size={18} aria-hidden="true" />
        </button>
      ) : null}
      {foldedError ? (
        <p className="v2-group__message v2-group__message--error" role="alert">
          {foldedError}
        </p>
      ) : null}
      <Fold open={expanded} label={fold ? undefined : ctx.copy.choicesFor(option.name)}>
        <GroupsV2 groups={groups} path={childPath} ctx={ctx} />
      </Fold>
    </div>
  );
}

/**
 * Content that folds open and shut by height. On the way out it keeps showing what it showed when it was
 * open, for the length of the fold, so the picks do not blank before the rows slide away.
 */
function Fold({ open, label, children }: { open: boolean; label?: string; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  const [frozen, setFrozen] = useState(children);
  // Adjusting state while rendering, as React documents for a value that follows a prop.
  if (open && !mounted) setMounted(true);
  if (open && frozen !== children) setFrozen(children);

  useEffect(() => {
    if (open) {
      const frame = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(frame);
    }
    const timer = setTimeout(
      () => {
        setMounted(false);
        setShown(false);
      },
      prefersReducedMotion() ? 0 : motionV2.quick,
    );
    return () => clearTimeout(timer);
  }, [open]);

  if (!mounted) return null;
  return (
    <div className="v2-fold" data-open={open && shown} role={label ? "group" : undefined} aria-label={label} inert={!open}>
      <div className="v2-fold__inner">{open ? children : frozen}</div>
    </div>
  );
}

function OptionMedia({ option, large = false }: { option: ModifierOption; large?: boolean }) {
  // An option without a photo, or one whose file fails to load, shows the default option picture (ORD2-15a).
  const [failed, setFailed] = useState(false);
  const photo = option.images?.[0] && !failed;
  return (
    <span className={large ? "v2-media v2-media--large" : "v2-media"} aria-hidden="true">
      {photo ? (
        <Image src={option.images![0]} alt="" fill sizes={large ? "(min-width: 620px) 280px, 46vw" : "48px"} unoptimized onError={() => setFailed(true)} />
      ) : (
        <DefaultArt kind="option" art={optionArtOf(option.artKind)} />
      )}
    </span>
  );
}

function StepEntry({ option, groups, path, ctx }: { option: ModifierOption; groups: ModifierGroup[]; path: readonly string[]; ctx: CustomizationContext }) {
  const { copy, selections } = ctx;
  const childPath = [...path, option.id];
  const names = pickedBelow(option, selections, path);
  const incomplete = firstShortfall(groups, selections, childPath) !== null;
  return (
    <button type="button" className="v2-step-entry" data-step-key={childPath.join("/")} onClick={() => ctx.onStep(childPath)} aria-label={copy.stepOpenFor(option.name)}>
      <span className="v2-step-entry__text">
        <strong>{copy.stepOpen}</strong>
        {names.length ? <small>{names.join(", ")}</small> : null}
      </span>
      {incomplete ? <span className="status-chip">{copy.stepNeeded}</span> : null}
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  );
}

/** A level 4 or 5 step: the groups of the option the guest opened, with the way back and where they are. */
export function StepPanel({
  itemName,
  rootGroups,
  step,
  direction,
  ctx,
  onBack,
}: {
  itemName: string;
  rootGroups: readonly ModifierGroup[];
  step: readonly string[];
  direction: "forward" | "back";
  ctx: CustomizationContext;
  onBack: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const options = optionsAlong(rootGroups, step);
  const root = options?.at(-1);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [step.length]);
  if (!options || !root) return null;
  const { n, of } = stepPosition(root, step.length);
  return (
    <section className="v2-step" data-direction={direction} aria-labelledby="item-step-title">
      <div className="v2-step__bar">
        <button type="button" className="v2-step__back" onClick={onBack}>
          <ChevronLeft size={18} aria-hidden="true" />
          {ctx.copy.stepBack}
        </button>
        <p className="v2-step__count">{ctx.copy.stepOf(n, of)}</p>
      </div>
      <h3 id="item-step-title" ref={heading} tabIndex={-1}>
        {root.name}
      </h3>
      <ol className="v2-step__trail" aria-label={ctx.copy.stepTrail}>
        {[itemName, ...options.slice(0, -1).map((option) => option.name)].map((name, index) => (
          <li key={`${index}:${name}`}>{name}</li>
        ))}
      </ol>
      <GroupsV2 groups={root.modifierGroups ?? []} path={step} ctx={ctx} />
    </section>
  );
}
