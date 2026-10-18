"use client";

import { useState } from "react";
import { formatQuantityNumber, parseQuantity, priceJumps, type IngredientUnit } from "@/lib/costing/quantity";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * Corrects one store's purchase price for an ingredient, or drops it so the store uses the merchant
 * price again. A price more than three times off the one in use needs a tick, as on a delivery.
 */
export function BranchPriceForm({
  action,
  idPrefix,
  storeName,
  unit,
  current,
  hasStorePrice,
}: {
  action: Action;
  idPrefix: string;
  storeName: string;
  unit: IngredientUnit;
  /** The price in use at this store now. */
  current: { packCost: number; packQtyMilli: number };
  /** Whether the store has its own price; only then can it go back to the merchant price. */
  hasStorePrice: boolean;
}) {
  const [cost, setCost] = useState(hasStorePrice ? String(current.packCost) : "");
  const [qty, setQty] = useState(hasStorePrice ? formatQuantityNumber(current.packQtyMilli) : "");
  const parsedQty = parseQuantity(qty, "Isi");
  const rupiah = /^\d{1,3}(\.\d{3})+$|^\d+$/.test(cost.trim()) ? Number(cost.trim().replaceAll(".", "")) : null;
  const jumps =
    parsedQty.ok && parsedQty.value > 0 && rupiah !== null && rupiah > 0 && Number.isSafeInteger(rupiah)
      ? priceJumps(current, { packCost: rupiah, packQtyMilli: parsedQty.value })
      : false;

  return (
    <section className="studio-branch-price" aria-labelledby={`${idPrefix}-title`}>
      <h4 id={`${idPrefix}-title`}>Harga beli cabang {storeName}</h4>
      <p className="admin-muted studio-stock-hint">
        {hasStorePrice
          ? "Hanya untuk cabang ini. Perbaiki kalau total nota tadi salah ketik."
          : "Cabang ini memakai harga merchant. Isi kalau cabang ini membeli dengan harga lain."}
      </p>
      <ActionForm action={action} className="admin-form admin-form-grid">
        <label htmlFor={`${idPrefix}-cost`}>Harga beli cabang (Rp)</label>
        <input
          id={`${idPrefix}-cost`}
          name="packCost"
          inputMode="numeric"
          required
          autoComplete="off"
          value={cost}
          placeholder="Contoh: 250.000"
          onChange={(event) => setCost(event.target.value)}
        />
        <label htmlFor={`${idPrefix}-qty`}>Untuk berapa {unit}</label>
        <span className="studio-unit-input">
          <input
            id={`${idPrefix}-qty`}
            name="packQty"
            inputMode="decimal"
            required
            autoComplete="off"
            value={qty}
            placeholder="Contoh: 1.000"
            onChange={(event) => setQty(event.target.value)}
          />
          <span aria-hidden="true">{unit}</span>
        </span>
        {jumps && (
          <>
            <p className="admin-span studio-price-preview" data-tone="warning" role="status">
              Lebih dari 3 kali berbeda dari harga sekarang: periksa harga dan isinya.
            </p>
            <label className="admin-span studio-price-confirm">
              <input type="checkbox" name="confirmPrice" value="yes" required /> Harga ini benar, pakai untuk food cost
            </label>
          </>
        )}
        <div className="admin-span">
          <SubmitButton variant="quiet">Simpan harga cabang</SubmitButton>
        </div>
      </ActionForm>
      {hasStorePrice && (
        <ActionForm action={action} confirm={`Pakai harga merchant lagi untuk ${storeName}?`}>
          <input type="hidden" name="mode" value="clear" />
          <SubmitButton variant="quiet">Pakai harga merchant</SubmitButton>
        </ActionForm>
      )}
    </section>
  );
}
