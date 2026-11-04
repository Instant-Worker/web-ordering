"use client";

import { useOptimistic, useState, useTransition } from "react";
import { ResultMessage } from "./ResultMessage";
import { setWaRepliesAction } from "../wa-replies-actions";

/**
 * "Balas pesan tamu di WhatsApp" (ADR-091): the switch for the guest keywords. Off, the Servana number
 * stays silent to POIN, VOUCHER and BANTUAN, and only BERHENTI and STOP are still answered, because that
 * is the guest's right and does not depend on a setting.
 */
export function WaRepliesSwitch({ slug, on, canEdit }: { slug: string; on: boolean; canEdit: boolean }) {
  const [shown, setShown] = useOptimistic(on, (_current, next: boolean) => next);
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();

  const flip = (next: boolean) =>
    start(async () => {
      setError(null);
      setShown(next);
      const result = await setWaRepliesAction(slug, next);
      if (!result.ok) setError(result.error);
    });

  return (
    <div className="crm-card crm-auto-switch-card">
      <label className="studio-switch crm-auto-switch">
        <input type="checkbox" role="switch" checked={shown} onChange={(e) => flip(e.target.checked)} disabled={!canEdit} />
        <span className="studio-switch-track" aria-hidden="true" />
        <span>
          Balas pesan tamu di WhatsApp
          <span className="studio-switch-help">Tamu bisa kirim POIN, VOUCHER, BANTUAN ke WhatsApp Servana.</span>
        </span>
      </label>
      {error && (
        <ResultMessage reveal className="admin-error" role="alert">
          {error}
        </ResultMessage>
      )}
    </div>
  );
}
