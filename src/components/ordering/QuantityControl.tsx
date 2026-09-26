"use client";

import { Minus, Plus, Trash2 } from "lucide-react";
import { useOrder } from "./OrderProvider";

export function QuantityControl({
  quantity,
  onDecrease,
  onIncrease,
  compact = false,
  allowRemove = true,
}: {
  quantity: number;
  onDecrease: () => void;
  onIncrease: () => void;
  compact?: boolean;
  allowRemove?: boolean;
}) {
  const { copy } = useOrder();
  const canRemove = quantity === 1 && allowRemove;
  const DecreaseIcon = canRemove ? Trash2 : Minus;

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
      <button type="button" onClick={onIncrease} aria-label={copy.increase}>
        <Plus size={compact ? 17 : 20} aria-hidden="true" />
      </button>
    </div>
  );
}
