import { Minus, Plus, Trash2 } from "lucide-react";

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
  const canRemove = quantity === 1 && allowRemove;
  const DecreaseIcon = canRemove ? Trash2 : Minus;

  return (
    <div className={compact ? "quantity-control quantity-control--compact" : "quantity-control"}>
      <button
        type="button"
        onClick={onDecrease}
        disabled={quantity === 1 && !allowRemove}
        aria-label={canRemove ? "Remove item" : "Decrease quantity"}
      >
        <DecreaseIcon size={compact ? 17 : 19} aria-hidden="true" />
      </button>
      <span aria-label={`Quantity ${quantity}`}>{quantity}</span>
      <button type="button" onClick={onIncrease} aria-label="Increase quantity">
        <Plus size={compact ? 17 : 20} aria-hidden="true" />
      </button>
    </div>
  );
}
