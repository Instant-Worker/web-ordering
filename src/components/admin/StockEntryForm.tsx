"use client";

import { useId, useState } from "react";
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
 * One dish's stock at one store: goods in, goods out with a reason, or a shelf count. The fields
 * change with the choice so staff only see what that action needs.
 */
export function StockEntryForm({
  action,
  storeId,
  dishId,
  dishName,
  onHand,
  reasons,
}: {
  action: Action;
  storeId: string;
  dishId: string;
  dishName: string;
  onHand: number;
  reasons: Record<string, string>;
}) {
  const id = useId();
  const [kind, setKind] = useState<Kind>("in");
  const [reason, setReason] = useState("waste");
  const current = KINDS.find((k) => k.value === kind)!;

  return (
    <ActionForm action={action} resetOnSave className="studio-stock-entry" aria-label={`Catat stok ${dishName}`}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="dishId" value={dishId} />
      <fieldset>
        <legend className="admin-visually-hidden">Jenis catatan untuk {dishName}</legend>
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
        <label htmlFor={`${id}-qty`}>{current.qtyLabel}</label>
        <input id={`${id}-qty`} name="qty" inputMode="numeric" required autoComplete="off" placeholder={kind === "count" ? `Sistem: ${onHand}` : undefined} />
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
          placeholder={kind === "in" ? "Contoh: kiriman supplier pagi" : kind === "out" ? "Contoh: kemasan penyok" : "Contoh: hitung tutup toko"}
        />
      </div>
      <p className="admin-muted studio-stock-hint">
        {kind === "in" && "Tambahkan barang yang baru datang. Stok bertambah sebanyak jumlah ini."}
        {kind === "out" &&
          (reason === "transfer"
            ? "Ini hanya mengurangi stok di toko ini. Setelah barang sampai, catat Masuk di toko tujuan."
            : "Kurangi barang yang keluar bukan karena terjual. Penjualan sudah mengurangi stok otomatis.")}
        {kind === "count" && `Tulis jumlah yang benar-benar ada di rak. Sistem mencatat selisihnya dari ${onHand}.`}
      </p>
      <div>
        <SubmitButton variant="quiet">{current.button}</SubmitButton>
      </div>
    </ActionForm>
  );
}
