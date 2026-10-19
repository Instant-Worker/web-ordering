"use client";

import { useEffect, useState } from "react";
import { FREE_CONFIRM_FIELD, FREE_CONFIRM_LABEL, typedPriceIsZero } from "@/lib/menu/free-price";

/** The "Gratis? Ya, item ini Rp0" tick, the same in quick add and the full editor. */
export function FreePriceConfirm({
  checked,
  onChange,
  className,
  name = FREE_CONFIRM_FIELD,
  label = FREE_CONFIRM_LABEL,
}: {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  className?: string;
  /** The "Harga per toko" grid names one tick per store or per store and channel (`storeFreeConfirmField`). */
  name?: string;
  /** A per-channel tick names its channel, so each reads apart from the others. */
  label?: string;
}) {
  return (
    <label className={["admin-check studio-quick-free", className].filter(Boolean).join(" ")}>
      <input
        type="checkbox"
        name={name}
        checked={checked}
        onChange={onChange ? (event) => onChange(event.target.checked) : undefined}
      />{" "}
      {label}
    </label>
  );
}

/**
 * The editor's tick, shown while the price field (by id) reads Rp0 on an item that was not free
 * before. The editor saves by itself, so ticking it sends the save again with the confirmation.
 */
export function FreePriceConfirmFor({ priceInputId, wasFree }: { priceInputId: string; wasFree: boolean }) {
  const [zero, setZero] = useState(false);
  useEffect(() => {
    const input = document.getElementById(priceInputId);
    if (!(input instanceof HTMLInputElement)) return;
    const read = () => setZero(typedPriceIsZero(input.value));
    read();
    input.addEventListener("input", read);
    return () => input.removeEventListener("input", read);
  }, [priceInputId]);
  if (wasFree || !zero) return null;
  return <FreePriceConfirm className="admin-span" />;
}
