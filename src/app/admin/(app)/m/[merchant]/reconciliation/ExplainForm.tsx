"use client";

import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import type { ActionState } from "@/components/admin/action-state";
import { EXPLAIN_NOTE_MAX } from "@/lib/recon/limits";

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** "Tandai sudah dijelaskan" and "Batalkan tanda" for one row. The note is optional; it changes no number. */
export function ExplainForm({ orderNo, explained, explain, undo }: { orderNo: string; explained: boolean; explain: Action; undo: Action }) {
  return (
    <ActionForm action={explained ? undo : explain} className="recon-explain" aria-label={`Catatan untuk pesanan ${orderNo}`}>
      <label>
        Catatan (boleh kosong)
        <input name="note" maxLength={EXPLAIN_NOTE_MAX} autoComplete="off" />
      </label>
      <SubmitButton variant="quiet" aria-label={`${explained ? "Batalkan tanda" : "Tandai sudah dijelaskan"}, pesanan ${orderNo}`}>
        {explained ? "Batalkan tanda" : "Tandai sudah dijelaskan"}
      </SubmitButton>
    </ActionForm>
  );
}
