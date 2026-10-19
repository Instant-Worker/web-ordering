"use client";

import { useMemo, useState } from "react";
import { defaultPicks, optionSoldOut, openPriceProblem, pickProblems, qtyLimitMessage, unitPrice, type MenuIndex, type OptionPick } from "@/lib/counter/cart";
import type { Channel, SnapshotGroup } from "@/lib/counter/types";
import { formatRupiah } from "@/lib/printing/layout";
import { Sheet } from "./Sheet";
import { parseRupiah, rupiah } from "./format";

/*
 * Customizing one dish before it goes into the cart. Groups follow the menu's rules: a group that takes
 * one option behaves like a radio set, one that takes several like checkboxes up to its maximum, and an
 * option with its own customizations opens them underneath. An open-price dish asks for its price first,
 * within the range set in Studio. The server checks the same rules again.
 */

export interface DishDraft {
  dishId: string;
  qty: number;
  note: string;
  picks: OptionPick[];
  /** The price typed for one unit of an open-price dish. */
  price?: number;
}

export function newDraft(index: MenuIndex, dishId: string): DishDraft {
  return { dishId, qty: 1, note: "", picks: defaultPicks(index, dishId) };
}

export function DishSheet({
  index,
  channel,
  initial,
  editing,
  maxQty = Number.POSITIVE_INFINITY,
  allowNotes = true,
  onClose,
  onSave,
}: {
  index: MenuIndex;
  channel: Channel;
  initial: DishDraft;
  editing: boolean;
  /** How many of this dish the order can still take, this line included (the store's maximum per dish). */
  maxQty?: number;
  /** The store takes item notes ("catatan per item", the store's own setting over the merchant's); the server refuses one otherwise (#397). */
  allowNotes?: boolean;
  onClose: () => void;
  onSave: (draft: DishDraft) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [typed, setTyped] = useState<number | null>(initial.price ?? null);
  const [tried, setTried] = useState(false);
  const dish = index.dishes.get(draft.dishId);
  const problems = useMemo(() => pickProblems(index, draft.dishId, draft.picks), [index, draft]);
  const unit = unitPrice(index, draft.dishId, draft.picks, channel, typed ?? undefined);
  if (!dish) return null;
  const priceProblem = openPriceProblem(dish, typed);
  const cap = Math.min(999, maxQty);
  const atLimit = index.maxQtyPerItem !== null && draft.qty >= maxQty;
  const overLimit = index.maxQtyPerItem !== null && draft.qty > maxQty;

  const save = () => {
    if (problems.length || priceProblem || overLimit) return setTried(true);
    onSave(dish.openPrice && typed !== null ? { ...draft, price: typed } : draft);
  };

  return (
    <Sheet
      title={dish.name}
      onClose={onClose}
      footer={
        <>
          <div className="c-stepper c-stepper-inline" role="group" aria-label="Jumlah" aria-describedby={atLimit ? "dish-qty-limit" : undefined}>
            <button type="button" onClick={() => setDraft({ ...draft, qty: Math.max(1, draft.qty - 1) })} aria-label="Kurangi jumlah" disabled={draft.qty <= 1}>
              −
            </button>
            <output aria-live="polite">{draft.qty}</output>
            <button type="button" onClick={() => setDraft({ ...draft, qty: Math.min(cap, draft.qty + 1) })} aria-label="Tambah jumlah" disabled={draft.qty >= cap}>
              +
            </button>
          </div>
          <button
            type="button"
            className="c-btn c-btn-primary c-btn-xl"
            onClick={save}
            aria-describedby={tried && (problems.length || priceProblem) ? "dish-problems" : undefined}
          >
            {editing ? "Simpan" : "Tambah"} · {rupiah(unit * draft.qty)}
          </button>
        </>
      }
    >
      {dish.openPrice ? (
        <label className="c-field">
          <span>Harga per porsi (Rp)</span>
          <input
            className="c-input c-input-big"
            inputMode="numeric"
            autoComplete="off"
            value={typed === null ? "" : formatRupiah(typed)}
            onChange={(e) => setTyped(e.target.value.replace(/\D/g, "") ? parseRupiah(e.target.value) : null)}
            aria-describedby="dish-open-price-range"
            aria-invalid={tried && priceProblem ? true : undefined}
            data-autofocus
          />
          <small id="dish-open-price-range" className="c-muted">
            Harga terbuka, antara {rupiah(dish.openPrice.min)} dan {rupiah(dish.openPrice.max)}.
          </small>
        </label>
      ) : dish.groups.length === 0 ? (
        <p className="c-muted">Tidak ada pilihan untuk menu ini.</p>
      ) : null}
      <Groups index={index} channel={channel} groups={dish.groups} picks={draft.picks} showNeeds={tried} onChange={(picks) => setDraft({ ...draft, picks })} />
      {allowNotes ? (
        <label className="c-field">
          <span>Catatan untuk dapur</span>
          <textarea className="c-input" rows={2} maxLength={200} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="Contoh: tanpa es" />
        </label>
      ) : null}
      {atLimit && index.maxQtyPerItem !== null ? (
        <p id="dish-qty-limit" className="c-muted" role={overLimit ? "alert" : undefined}>
          {qtyLimitMessage(index.maxQtyPerItem, dish.name)}
          {overLimit ? " Kurangi jumlahnya." : ""}
        </p>
      ) : null}
      {tried && (problems.length || priceProblem) ? (
        <ul id="dish-problems" className="c-problems" role="alert">
          {priceProblem ? <li>{priceProblem}</li> : null}
          {problems.map((p) => (
            <li key={p.groupId}>{p.message}</li>
          ))}
        </ul>
      ) : null}
    </Sheet>
  );
}

function Groups({
  index,
  channel,
  groups,
  picks,
  showNeeds,
  onChange,
}: {
  index: MenuIndex;
  channel: Channel;
  groups: SnapshotGroup[];
  picks: OptionPick[];
  showNeeds: boolean;
  onChange: (picks: OptionPick[]) => void;
}) {
  return (
    <>
      {groups.map((group) => (
        <Group key={group.id} index={index} channel={channel} group={group} picks={picks} showNeeds={showNeeds} onChange={onChange} />
      ))}
    </>
  );
}

function ruleText(group: SnapshotGroup): string {
  const max = group.maxSelect;
  if (group.minSelect === 0) return max === null ? "Opsional" : `Opsional, maks. ${max}`;
  if (max === group.minSelect) return group.minSelect === 1 ? "Wajib pilih 1" : `Wajib pilih ${max}`;
  return max === null ? `Pilih min. ${group.minSelect}` : `Pilih ${group.minSelect}–${max}`;
}

function Group({
  index,
  channel,
  group,
  picks,
  showNeeds,
  onChange,
}: {
  index: MenuIndex;
  channel: Channel;
  group: SnapshotGroup;
  picks: OptionPick[];
  showNeeds: boolean;
  onChange: (picks: OptionPick[]) => void;
}) {
  const inGroup = picks.filter((p) => group.options.some((o) => o.id === p.optionId));
  const count = inGroup.reduce((sum, p) => sum + p.qty, 0);
  const max = group.maxSelect ?? Number.POSITIVE_INFINITY;
  const single = max === 1;
  const short = showNeeds && count < group.minSelect;

  const setOption = (optionId: string, qty: number) => {
    const others = picks.filter((p) => p.optionId !== optionId && (!single || !group.options.some((o) => o.id === p.optionId)));
    if (qty <= 0) return onChange(picks.filter((p) => p.optionId !== optionId));
    const existing = picks.find((p) => p.optionId === optionId);
    const option = group.options.find((o) => o.id === optionId)!;
    const next = existing ? { ...existing, qty } : { optionId, qty, picks: defaultPicks(index, option.dishId) };
    onChange([...others, next]);
  };

  return (
    <fieldset className="c-group">
      <legend>
        {group.name}
        <small className={short ? "c-group-need" : undefined}>{ruleText(group)}</small>
      </legend>
      <div className="c-options">
        {group.options.map((option) => {
          const pick = picks.find((p) => p.optionId === option.id);
          const delta = option.priceDelta[channel] ?? 0;
          const full = !pick && !single && count >= max;
          const soldOut = optionSoldOut(index, option.dishId, channel);
          return (
            <div key={option.id} className="c-option-wrap">
              <button
                type="button"
                className="c-option"
                aria-pressed={Boolean(pick)}
                disabled={soldOut || full}
                onClick={() => {
                  if (!pick) setOption(option.id, 1);
                  // A required single choice stays picked; picking another option replaces it.
                  else if (!single || group.minSelect === 0) setOption(option.id, 0);
                }}
              >
                <span className="c-option-name">{option.name}</span>
                <span className="c-option-price">{soldOut ? "Habis" : delta ? `+${rupiah(delta)}` : ""}</span>
              </button>
              {pick && option.maxQty > 1 ? (
                <div className="c-option-qty" role="group" aria-label={`Jumlah ${option.name}`}>
                  <button type="button" className="c-mini" onClick={() => setOption(option.id, pick.qty - 1)} aria-label={`Kurangi ${option.name}`}>
                    −
                  </button>
                  <output>{pick.qty}</output>
                  <button
                    type="button"
                    className="c-mini"
                    onClick={() => setOption(option.id, pick.qty + 1)}
                    disabled={pick.qty >= option.maxQty || count >= max}
                    aria-label={`Tambah ${option.name}`}
                  >
                    +
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {inGroup.map((pick) => {
        const option = group.options.find((o) => o.id === pick.optionId);
        const child = option ? index.dishes.get(option.dishId) : undefined;
        if (!child?.groups.length) return null;
        return (
          <div key={pick.optionId} className="c-nested">
            <Groups
              index={index}
              channel={channel}
              groups={child.groups}
              picks={pick.picks}
              showNeeds={showNeeds}
              onChange={(childPicks) => onChange(picks.map((p) => (p.optionId === pick.optionId ? { ...p, picks: childPicks } : p)))}
            />
          </div>
        );
      })}
    </fieldset>
  );
}
