"use client";

import { CheckCircle2, X } from "lucide-react";
import { useOrder } from "./OrderProvider";

export function OrderToast() {
  const { toastMessage, dismissToast } = useOrder();

  if (!toastMessage) return null;

  return (
    <div className="order-toast" role="status" aria-live="polite">
      <CheckCircle2 size={20} aria-hidden="true" />
      <span>{toastMessage}</span>
      <button type="button" onClick={dismissToast} aria-label="Dismiss confirmation">
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
}
