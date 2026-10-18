"use client";

import { useId, useState } from "react";
import { COST_CATEGORIES, COST_CATEGORY_LABELS, type CostCategory, type CostRecurrence } from "@/lib/pnl/proration";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

export interface CostFormValues {
  storeId: string | null;
  category: CostCategory;
  description: string;
  amount: number;
  recurrence: CostRecurrence;
  startsOn: string;
  endsOn: string | null;
}

/**
 * One operating cost (ADR-052): which store (or the head office), what kind, how much, monthly or once.
 * A monthly cost asks for the first day and, optionally, the last; a one-off cost for the day it was paid.
 */
export function CostForm({
  action,
  stores,
  headOffice,
  initial,
  submitLabel,
  today,
}: {
  action: Action;
  stores: readonly { id: string; name: string }[];
  /** Offer "Pusat": only for staff who see every store. */
  headOffice: boolean;
  initial?: CostFormValues;
  submitLabel: string;
  today: string;
}) {
  const id = useId();
  const [recurrence, setRecurrence] = useState<CostRecurrence>(initial?.recurrence ?? "monthly");
  const monthStart = `${today.slice(0, 7)}-01`;

  return (
    <ActionForm action={action} resetOnSave={!initial} className="admin-form admin-form-grid pnl-cost-form" aria-label={submitLabel}>
      <label htmlFor={`${id}-store`}>Cabang</label>
      <select id={`${id}-store`} name="store" defaultValue={initial ? (initial.storeId ?? "") : (stores[0]?.id ?? "")} required={!headOffice}>
        {stores.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
        {headOffice && <option value="">Pusat (hanya di kolom Semua)</option>}
      </select>

      <label htmlFor={`${id}-category`}>Jenis biaya</label>
      <select id={`${id}-category`} name="category" defaultValue={initial?.category ?? "rent"}>
        {COST_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {COST_CATEGORY_LABELS[c]}
          </option>
        ))}
      </select>

      <fieldset>
        <legend>Berulang</legend>
        <div className="studio-segments">
          {(
            [
              ["monthly", "Tiap bulan"],
              ["once", "Sekali"],
            ] as const
          ).map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="recurrence" value={value} checked={recurrence === value} onChange={() => setRecurrence(value)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label htmlFor={`${id}-amount`}>{recurrence === "monthly" ? "Jumlah per bulan (Rp)" : "Jumlah (Rp)"}</label>
      <input
        id={`${id}-amount`}
        name="amount"
        inputMode="numeric"
        autoComplete="off"
        required
        placeholder="mis. 6.000.000"
        defaultValue={initial ? initial.amount.toLocaleString("id-ID") : undefined}
      />

      <label htmlFor={`${id}-start`}>{recurrence === "monthly" ? "Berlaku mulai" : "Tanggal"}</label>
      <input id={`${id}-start`} type="date" name="startsOn" required defaultValue={initial?.startsOn ?? (recurrence === "monthly" ? monthStart : today)} />

      {recurrence === "monthly" && (
        <>
          <label htmlFor={`${id}-end`}>Sampai (opsional)</label>
          <input id={`${id}-end`} type="date" name="endsOn" defaultValue={initial?.endsOn ?? ""} aria-describedby={`${id}-end-hint`} />
          <p id={`${id}-end-hint`} className="admin-muted">
            Kosongkan kalau masih berjalan. Kalau jumlahnya berubah, isi tanggal terakhir di sini lalu catat biaya baru, supaya laba rugi bulan lalu tidak ikut berubah.
          </p>
        </>
      )}

      <label htmlFor={`${id}-note`}>Keterangan (opsional)</label>
      <input id={`${id}-note`} name="description" maxLength={120} autoComplete="off" placeholder="mis. Sewa ruko" defaultValue={initial?.description} />

      <div className="admin-span">
        <SubmitButton>{submitLabel}</SubmitButton>
      </div>
    </ActionForm>
  );
}
