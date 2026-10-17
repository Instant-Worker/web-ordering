"use client";

import { useState } from "react";
import { INGREDIENT_UNITS, UNIT_LABELS, formatQuantityNumber, type IngredientUnit } from "@/lib/costing/quantity";

/**
 * An ingredient's fields: name, unit, purchase price per pack and when to warn it is running low.
 * The unit shows next to every quantity, so staff see "per 1.000 g" while they type.
 */
export function IngredientFields({
  idPrefix,
  value,
}: {
  idPrefix: string;
  value?: { name: string; unit: IngredientUnit; packCost: number; packQtyMilli: number; lowStockMilli: number | null };
}) {
  const [unit, setUnit] = useState<IngredientUnit>(value?.unit ?? "g");
  return (
    <>
      <label htmlFor={`${idPrefix}-name`}>Nama bahan</label>
      <input id={`${idPrefix}-name`} name="name" required maxLength={80} autoComplete="off" defaultValue={value?.name} placeholder="Contoh: Biji kopi espresso" />
      <label htmlFor={`${idPrefix}-unit`}>Satuan</label>
      <select id={`${idPrefix}-unit`} name="unit" value={unit} onChange={(event) => setUnit(event.target.value as IngredientUnit)}>
        {INGREDIENT_UNITS.map((u) => (
          <option key={u} value={u}>
            {UNIT_LABELS[u]}
          </option>
        ))}
      </select>
      <label htmlFor={`${idPrefix}-cost`}>Harga beli merchant (Rp)</label>
      <input
        id={`${idPrefix}-cost`}
        name="packCost"
        inputMode="numeric"
        required
        autoComplete="off"
        defaultValue={value ? String(value.packCost) : undefined}
        placeholder="Contoh: 250.000"
        aria-describedby={`${idPrefix}-cost-hint`}
      />
      <label htmlFor={`${idPrefix}-pack`}>Untuk berapa {unit}</label>
      <span className="studio-unit-input">
        <input
          id={`${idPrefix}-pack`}
          name="packQty"
          inputMode="decimal"
          required
          autoComplete="off"
          defaultValue={value ? formatQuantityNumber(value.packQtyMilli) : "1"}
          placeholder="Contoh: 1.000"
          aria-describedby={`${idPrefix}-cost-hint`}
        />
        <span aria-hidden="true">{unit}</span>
      </span>
      <p id={`${idPrefix}-cost-hint`} className="admin-muted admin-span">
        Tulis seperti di nota belanja, misalnya Rp250.000 untuk 1.000 g. Harga merchant dipakai untuk food cost di cabang yang belum punya harga beli sendiri.
      </p>
      <label htmlFor={`${idPrefix}-low`}>Tandai menipis saat sisa</label>
      <span className="studio-unit-input">
        <input
          id={`${idPrefix}-low`}
          name="lowStock"
          inputMode="decimal"
          autoComplete="off"
          defaultValue={value?.lowStockMilli == null ? "" : formatQuantityNumber(value.lowStockMilli)}
          placeholder="Opsional"
        />
        <span aria-hidden="true">{unit}</span>
      </span>
    </>
  );
}
