"use client";

import { Minus, Plus, Trash2 } from "lucide-react";
import { useOrder } from "./OrderProvider";

export function QuantityControl({
  quantity,
  onDecrease,
  onIncrease,
  compact = false,
  allowRemove = true,
  max,
  limit,
  dishName,
}: {
  quantity: number;
  onDecrease: () => void;
  onIncrease: () => void;
  compact?: boolean;
  allowRemove?: boolean;
  /** The most this control may reach: what the store's maximum per dish leaves for this line (#216). */
  max?: number;
  /** The store's maximum per dish itself, for the "Maksimal N <dish> per pesanan" message. */
  limit?: number;
  /** The dish the limit is about, named in that message (#267). */
  dishName: string;
}) {
  const { copy } = useOrder();
  const canRemove = quantity === 1 && allowRemove;
  const DecreaseIcon = canRemove ? Trash2 : Minus;
  const atMax = max !== undefined && quantity >= max;

  return (
    <div className={compact ? "quantity-control quantity-control--compact" : "quantity-control"}>
      <button
        type="button"
        onClick={onDecrease}
        disabled={quantity === 1 && !allowRemove}
        aria-label={canRemove ? copy.remove : copy.decrease}
      >
        <DecreaseIcon size={compact ? 17 : 19} aria-hidden="true" />
      </button>
      <span aria-label={copy.quantity(quantity)}>{quantity}</span>
      <button type="button" onClick={onIncrease} disabled={atMax} aria-label={copy.increase} title={atMax ? copy.qtyLimit(limit ?? max, dishName) : undefined}>
        <Plus size={compact ? 17 : 20} aria-hidden="true" />
      </button>
    </div>
  );
}
