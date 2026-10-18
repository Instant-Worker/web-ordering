"use client";

import { useEffect, useId, useRef, useState } from "react";
import { costOf, formatQuantity, parseQuantity, priceJumps, type IngredientUnit } from "@/lib/costing/quantity";
import { formatIdr } from "@/lib/ordering/cart";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;
type Kind = "in" | "out" | "count";

const KINDS: { value: Kind; label: string; qtyLabel: string; button: string }[] = [
  { value: "in", label: "Masuk", qtyLabel: "Jumlah masuk", button: "Simpan stok masuk" },
  { value: "out", label: "Keluar", qtyLabel: "Jumlah keluar", button: "Simpan stok keluar" },
  { value: "count", label: "Hitung ulang", qtyLabel: "Jumlah di rak sekarang", button: "Simpan hasil hitung" },
];

/**
 * One item's stock at one store (a finished dish, or an ingredient with its unit): goods in, goods
 * out with a reason, or a shelf count. The fields change with the choice so staff only see what that
 * action needs.
 */
export function StockEntryForm({
  action,
  storeId,
  itemField = "dishId",
  itemId,
  itemName,
  onHand,
  unit,
  price,
  reasons,
}: {
  action: Action;
  storeId: string;
  /** The form field that carries the item's id. */
  itemField?: "dishId" | "ingredientId";
  itemId: string;
  itemName: string;
  /** What the system expects on the shelf, as staff read it ("1.250 g"). */
  onHand: number | string;
  /** An ingredient's unit: quantities may then have decimals, and a delivery can carry its cost. */
  unit?: IngredientUnit;
  /** The ingredient's purchase price in use at this store, to compare a delivery's price with. */
  price?: { packCost: number; packQtyMilli: number };
  reasons: Record<string, string>;
}) {
  const id = useId();
  const [kind, setKind] = useState<Kind>("in");
  const [reason, setReason] = useState("waste");
  const [qty, setQty] = useState("");
  const [total, setTotal] = useState("");
  const qtyRef = useRef<HTMLInputElement>(null);
  const current = KINDS.find((k) => k.value === kind)!;

  // The form clears itself after a save; the price preview clears with it.
  useEffect(() => {
    const form = qtyRef.current?.form;
    const clear = () => {
      setQty("");
      setTotal("");
    };
    form?.addEventListener("reset", clear);
    return () => form?.removeEventListener("reset", clear);
  }, []);

  // What the delivery makes the unit price, per the same quantity as the price in use ("per 1.000 g").
  const parsedQty = unit ? parseQuantity(qty, "Jumlah") : null;
  const totalRupiah = /^\d{1,3}(\.\d{3})+$|^\d+$/.test(total.trim()) ? Number(total.trim().replaceAll(".", "")) : null;
  const implied =
    unit && price && parsedQty?.ok && parsedQty.value > 0 && totalRupiah !== null && totalRupiah > 0 && Number.isSafeInteger(totalRupiah)
      ? { packCost: costOf(price.packQtyMilli, totalRupiah, parsedQty.value), packQtyMilli: price.packQtyMilli, jumps: priceJumps(price, { packCost: totalRupiah, packQtyMilli: parsedQty.value }) }
      : null;

  return (
    <ActionForm action={action} resetOnSave className="studio-stock-entry" aria-label={`Catat stok ${itemName}`}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name={itemField} value={itemId} />
      <fieldset>
        <legend className="admin-visually-hidden">Jenis catatan untuk {itemName}</legend>
        <div className="studio-segments">
          {KINDS.map((k) => (
            <label key={k.value}>
              <input type="radio" name="action" value={k.value} checked={kind === k.value} onChange={() => setKind(k.value)} />
              <span>{k.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="studio-stock-fields">
        <label htmlFor={`${id}-qty`}>
          {current.qtyLabel}
          {unit ? ` (${unit})` : ""}
        </label>
        <input
          ref={qtyRef}
          id={`${id}-qty`}
          name="qty"
          inputMode={unit ? "decimal" : "numeric"}
          required
          autoComplete="off"
          placeholder={kind === "count" ? `Sistem: ${onHand}` : undefined}
          onChange={(event) => setQty(event.target.value)}
        />
        {unit && <input type="hidden" name="unit" value={unit} />}
        {unit && kind === "in" && (
          <>
            <label htmlFor={`${id}-cost`}>Total harga beli (Rp, opsional)</label>
            <input
              id={`${id}-cost`}
              name="totalCost"
              inputMode="numeric"
              autoComplete="off"
              placeholder="Contoh: 250.000"
              aria-describedby={`${id}-cost-hint ${id}-cost-preview`}
              onChange={(event) => setTotal(event.target.value)}
            />
            <p id={`${id}-cost-hint`} className="admin-muted studio-stock-hint studio-stock-span">
              Diisi dari nota. Menjadi harga beli cabang ini dan dipakai untuk food cost. Kosongkan kalau tidak yakin: harga lama tetap
              dipakai.
            </p>
            <p id={`${id}-cost-preview`} className="studio-stock-span studio-price-preview" aria-live="polite" data-tone={implied?.jumps ? "warning" : undefined}>
              {implied && price && unit && (
                <>
                  Harga baru {formatIdr(implied.packCost)} per {formatQuantity(implied.packQtyMilli, unit)}, sekarang {formatIdr(price.packCost)}.
                  {implied.jumps && " Lebih dari 3 kali berbeda: periksa total dan jumlahnya."}
                </>
              )}
            </p>
            {implied?.jumps && (
              <label className="studio-stock-span studio-price-confirm">
                <input type="checkbox" name="confirmPrice" value="yes" required /> Harga ini benar, pakai untuk food cost
              </label>
            )}
          </>
        )}
        {kind === "out" && (
          <>
            <label htmlFor={`${id}-reason`}>Alasan</label>
            <select id={`${id}-reason`} name="outReason" value={reason} onChange={(event) => setReason(event.target.value)}>
              {Object.entries(reasons).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </>
        )}
        <label htmlFor={`${id}-note`}>Catatan (opsional)</label>
        <input
          id={`${id}-note`}
          name="note"
          maxLength={200}
          autoComplete="off"
          placeholder={kind === "in" ? "Contoh: kiriman supplier pagi" : kind === "out" ? "Contoh: kemasan penyok" : "Contoh: hitung tutup cabang"}
        />
      </div>
      <p className="admin-muted studio-stock-hint">
        {kind === "in" && "Tambahkan barang yang baru datang. Stok bertambah sebanyak jumlah ini."}
        {kind === "out" &&
          (reason === "transfer"
            ? "Ini hanya mengurangi stok di cabang ini. Setelah barang sampai, catat Masuk di cabang tujuan."
            : "Kurangi barang yang keluar bukan karena terjual. Penjualan sudah mengurangi stok otomatis.")}
        {kind === "count" && `Tulis jumlah yang benar-benar ada di rak. Sistem mencatat selisihnya dari ${onHand}.`}
      </p>
      <div>
        <SubmitButton variant="quiet">{current.button}</SubmitButton>
      </div>
    </ActionForm>
  );
}
