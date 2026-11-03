"use client";

import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import type { ActionState } from "@/components/admin/action-state";

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;
const GROUPS = [["qris", "QRIS"], ["ewallet", "E-wallet"], ["va", "Virtual account"], ["card", "Kartu"]] as const;

/** Late limit in business days, a setting and not a constant (R-REK-02). A blank group uses the default. */
export function LateForm({ action, value }: { action: Action; value: { default: number; groups: Partial<Record<string, number>> } }) {
  return (
    <ActionForm action={action} className="recon-late" aria-label="Batas terlambat pencairan">
      <label>
        Batas terlambat (hari kerja)
        <input name="default" type="number" min={0} max={60} defaultValue={value.default} required />
      </label>
      {GROUPS.map(([g, label]) => (
        <label key={g}>
          {label} (kosong = batas di atas)
          <input name={g} type="number" min={0} max={60} defaultValue={value.groups[g] ?? ""} />
        </label>
      ))}
      <SubmitButton variant="quiet">Simpan batas</SubmitButton>
    </ActionForm>
  );
}
