"use client";

import { useState } from "react";
import { useCounter } from "./CounterProvider";
import { ManualRefunds } from "./ManualRefunds";
import { StockScreen } from "./StockScreen";
import { StoreControls } from "./StoreControls";

/** Kelola: the store's open or closed state and ways of ordering (`store.write`), stock (`stock.manage`) and refunds to hand back (`payment.config`). */
export function ManageScreen() {
  const { snapshot } = useCounter();
  const perms = snapshot?.cashier.permissions ?? [];
  const sections = [
    ...(perms.includes("store.write") ? [{ id: "store" as const, label: "Toko" }] : []),
    ...(perms.includes("stock.manage") ? [{ id: "stock" as const, label: "Stok" }] : []),
    ...(perms.includes("payment.config") ? [{ id: "refund" as const, label: "Refund" }] : []),
  ];
  const [picked, setPicked] = useState<"store" | "stock" | "refund">(sections[0]?.id ?? "store");
  const current = sections.find((s) => s.id === picked) ?? sections[0];
  if (!current) return null;

  return (
    <div className="c-page c-manage">
      {sections.length > 1 ? (
        <div className="c-segment c-view-switch" role="group" aria-label="Bagian Kelola">
          {sections.map((s) => (
            <button key={s.id} type="button" aria-pressed={s.id === current.id} onClick={() => setPicked(s.id)}>
              {s.label}
            </button>
          ))}
        </div>
      ) : null}
      {current.id === "store" ? <StoreControls /> : current.id === "stock" ? <StockScreen /> : <ManualRefunds />}
    </div>
  );
}
