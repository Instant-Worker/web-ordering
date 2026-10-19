"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { Plus, X } from "lucide-react";
import { costOf, foodCostShare, formatQuantity, formatQuantityNumber, formatShare, parseQuantity, type IngredientUnit } from "@/lib/costing/quantity";
import { priceBasisText, type SellingPrice } from "@/lib/costing/badge";
import { formatIdr } from "@/lib/ordering/cart";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

export interface RecipeIngredient {
  id: string;
  name: string;
  unit: IngredientUnit;
}

export interface RecipePrice {
  packCost: number;
  packQtyMilli: number;
  pricedAt: Date;
  source: "store" | "merchant";
  /** Older than 30 days, worked out on the server. */
  stale: boolean;
}

/** One customization option of the item and the extra ingredients its own recipe adds. */
export interface RecipeOption {
  childDishId: string;
  groupName: string;
  name: string;
  /** Null when the option has no recipe, so it adds nothing. */
  lines: { name: string; unit: IngredientUnit; qtyMilli: number }[] | null;
}

/** Prices at one store (its last purchase, else the merchant's), and what each option adds there. */
export interface RecipePriceSet {
  storeId: string;
  storeName: string;
  timezone: string;
  prices: Record<string, RecipePrice>;
  optionCosts: Record<string, number>;
  /**
   * What the item sells for at this store and on which channel (its own price, else the base price),
   * so the share divides by the same store's price as the cost and can name it; null keeps the base
   * price (no store, or not an item).
   */
  sellingPrice: SellingPrice | null;
}

interface Row {
  key: number;
  ingredientId: string;
  qty: string;
}

/**
 * An item's recipe: one row per ingredient and how much of it one portion uses. For staff who may see
 * costs, each row shows its cost and the date of the price it uses, and a summary shows the cost per
 * portion and its share of the price, with the same integer arithmetic the server uses. Staff without
 * that permission get no prices at all: the page never sends them.
 */
export function RecipeEditor({
  action,
  dishName,
  ingredients,
  lines,
  price: basePrice,
  canEdit,
  priceSets,
  options,
  menuHref,
  perOption = false,
}: {
  action: Action;
  dishName: string;
  ingredients: RecipeIngredient[];
  lines: { ingredientId: string; qtyMilli: number }[];
  /**
   * The item's base price; null for a customization item or an open price. The share divides by the
   * chosen branch's own price for the item (its price set's `sellingPrice`) when it has one.
   */
  price: number | null;
  canEdit: boolean;
  /** One per store the viewer can open; empty when the viewer may not see costs. */
  priceSets: RecipePriceSet[];
  options: RecipeOption[];
  /** The menu's path; an option's recipe is edited at `${menuHref}/${childDishId}`. */
  menuHref: string;
  /**
   * This dish is a guest option, not a menu item. Its cost is added to the items that offer it.
   * Separate from `price`, which is also null for an open-price item: that one is still per portion.
   */
  perOption?: boolean;
}) {
  const id = useId();
  const next = useRef(lines.length + 1);
  const [rows, setRows] = useState<Row[]>(() =>
    lines.length ? lines.map((line, i) => ({ key: i, ingredientId: line.ingredientId, qty: formatQuantityNumber(line.qtyMilli) })) : [{ key: 0, ingredientId: "", qty: "" }],
  );
  const [storeId, setStoreId] = useState(priceSets[0]?.storeId ?? "");
  const set = priceSets.find((p) => p.storeId === storeId) ?? priceSets[0];
  const showCost = set !== undefined;
  const selling: SellingPrice | null = basePrice === null ? null : (set?.sellingPrice ?? { price: basePrice, channel: null });
  const price = selling?.price ?? null;
  const byId = new Map(ingredients.map((i) => [i.id, i]));
  const update = (key: number, patch: Partial<Row>) => setRows((list) => list.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const add = () => setRows((list) => [...list, { key: next.current++, ingredientId: "", qty: "" }]);
  const remove = (key: number) => setRows((list) => (list.length > 1 ? list.filter((row) => row.key !== key) : [{ key: next.current++, ingredientId: "", qty: "" }]));

  const lineCost = (row: Row): number | null => {
    const priceOf = set?.prices[row.ingredientId];
    const qty = parseQuantity(row.qty, "Jumlah");
    if (!priceOf || !qty.ok) return null;
    return costOf(qty.value, priceOf.packCost, priceOf.packQtyMilli);
  };
  const filled = rows.filter((row) => row.ingredientId);
  const costs = filled.map(lineCost);
  const complete = filled.length > 0 && costs.every((c) => c !== null);
  const total = complete ? costs.reduce<number>((sum, c) => sum + (c ?? 0), 0) : null;
  const share = price === null ? null : foodCostShare(total, price);
  const priceDate = (date: Date) =>
    new Date(date).toLocaleDateString("id-ID", { timeZone: set?.timezone ?? "Asia/Jakarta", day: "numeric", month: "short" });

  return (
    <div className="studio-recipe-wrap">
      {showCost && priceSets.length > 1 && (
        <div className="studio-recipe-store">
          <label htmlFor={`${id}-store`}>Harga di cabang</label>
          <select id={`${id}-store`} value={set.storeId} onChange={(event) => setStoreId(event.target.value)}>
            {priceSets.map((p) => (
              <option key={p.storeId} value={p.storeId}>
                {p.storeName}
              </option>
            ))}
          </select>
        </div>
      )}

      {showCost && (
        <div className="studio-recipe-summary" aria-live="polite">
          {filled.length === 0 ? (
            <p>
              <strong>Belum ada resep.</strong> Food cost {dishName} belum bisa dihitung.
            </p>
          ) : total === null ? (
            <p>Lengkapi jumlah setiap bahan untuk melihat {perOption ? "biaya per pilihan" : "modal per porsi"}.</p>
          ) : (
            <>
              <div className="studio-recipe-figures">
                <p>
                  <span>{perOption ? "Biaya per pilihan" : "Modal per porsi"}</span>
                  <strong>{formatIdr(total)}</strong>
                  {/* Names the price it is a share of, so the owner can check it against a price list (#256). */}
                  {share !== null && selling !== null && <span>{formatShare(share)} dari {priceBasisText(selling)}</span>}
                </p>
                {price !== null && (
                  <p>
                    {/* Below zero the item loses money; "Sisa ... laba" would read as profit. */}
                    <span>{price - total < 0 ? "Rugi per porsi" : "Sisa untuk biaya lain dan laba"}</span>
                    <strong data-tone={price - total < 0 ? "danger" : undefined}>{formatIdr(Math.abs(price - total))}</strong>
                  </p>
                )}
              </div>
              {share !== null && price !== null && (
                <div className="studio-recipe-bar" role="img" aria-label={`Food cost ${formatShare(share)} dari ${selling ? priceBasisText(selling) : `harga ${formatIdr(price)}`}`}>
                  <span style={{ width: `${Math.min(100, share / 100)}%` }} />
                </div>
              )}
              {perOption && <p className="admin-muted">Ditambahkan ke modal item menu yang memakai pilihan ini.</p>}
            </>
          )}
        </div>
      )}

      <ActionForm action={action} className="studio-recipe" aria-label={`Resep ${dishName}`}>
        <p className="studio-recipe-head" aria-hidden="true">
          <span>Bahan</span>
          <span>{showCost ? "Jumlah · biaya" : "Jumlah"}</span>
        </p>
        <ol className="studio-recipe-rows">
          {rows.map((row, index) => {
            const ingredient = byId.get(row.ingredientId);
            const cost = showCost ? lineCost(row) : null;
            const priceOf = set?.prices[row.ingredientId];
            const stale = priceOf?.stale ?? false;
            return (
              <li key={row.key} className="studio-recipe-row">
                <select
                  name="ingredientId"
                  aria-label={`Bahan baris ${index + 1}`}
                  value={row.ingredientId}
                  onChange={(event) => update(row.key, { ingredientId: event.target.value })}
                  disabled={!canEdit}
                >
                  <option value="">Pilih bahan</option>
                  {ingredients.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name} ({i.unit})
                    </option>
                  ))}
                </select>
                <span className="studio-unit-input">
                  <input
                    name="qty"
                    aria-label={`Jumlah baris ${index + 1}${ingredient ? ` dalam ${ingredient.unit}` : ""}`}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Jumlah"
                    value={row.qty}
                    onChange={(event) => update(row.key, { qty: event.target.value })}
                    readOnly={!canEdit}
                  />
                  <span aria-hidden="true">{ingredient?.unit ?? ""}</span>
                </span>
                {showCost && (
                  <span className="studio-recipe-cost">
                    <strong>{cost === null ? "—" : formatIdr(cost)}</strong>
                    {priceOf && (
                      <span className="studio-price-date" data-stale={stale ? "true" : undefined}>
                        {/* No whitespace before the hidden part, or it reads "17 Okt , harga merchant" (#256). */}
                        harga {priceDate(priceOf.pricedAt)}<span className="admin-visually-hidden">
                          {priceOf.source === "store" ? ", harga beli terakhir cabang ini" : ", harga merchant"}
                          {stale ? ", sudah lebih dari 30 hari" : ""}
                        </span>
                      </span>
                    )}
                  </span>
                )}
                {canEdit && (
                  <button type="button" className="admin-button admin-button-quiet studio-icon-button" onClick={() => remove(row.key)} aria-label={`Hapus baris ${index + 1}`}>
                    <X size={16} aria-hidden="true" />
                  </button>
                )}
              </li>
            );
          })}
        </ol>
        {canEdit && (
          <div className="studio-recipe-actions">
            <button type="button" className="admin-button admin-button-quiet" onClick={add}>
              <Plus size={16} aria-hidden="true" /> Tambah bahan
            </button>
            <SubmitButton variant="quiet">Simpan resep</SubmitButton>
          </div>
        )}
      </ActionForm>

      {options.length > 0 && (
        <section className="studio-recipe-options" aria-labelledby={`${id}-options`}>
          <h3 id={`${id}-options`}>Bahan tambahan per pilihan tamu</h3>
          <ul>
            {options.map((option) => {
              const extra = set?.optionCosts[option.childDishId];
              return (
                <li key={`${option.groupName}-${option.childDishId}`}>
                  <div>
                    <strong>{option.name}</strong>
                    <span className="admin-muted"> · {option.groupName}</span>
                    <p className="admin-muted">
                      {option.lines === null
                        ? "Belum ada resep, tidak menambah bahan"
                        : option.lines.map((line) => `${line.name} ${formatQuantity(line.qtyMilli, line.unit)}`).join(", ")}
                      {option.lines !== null && extra !== undefined && <> · +{formatIdr(extra)}</>}
                    </p>
                  </div>
                  <Link href={`${menuHref}/${option.childDishId}#recipe-title`}>
                    Atur<span className="admin-visually-hidden"> resep {option.name}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {showCost && (
        <p className="admin-muted studio-recipe-note">
          Biaya memakai harga beli terakhir cabang ini; kalau belum ada, harga merchant. Tanggal kuning berarti harga sudah lebih dari 30
          hari. Kasir tidak melihat harga beli atau food cost.
        </p>
      )}
    </div>
  );
}
