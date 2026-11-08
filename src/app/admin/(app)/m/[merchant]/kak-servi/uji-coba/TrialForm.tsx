"use client";

import { useActionState } from "react";
import type { TrialState } from "../robot-actions";

interface Props {
  action: (state: TrialState, formData: FormData) => Promise<TrialState>;
  stores: { id: string; name: string }[];
  left: number;
}

const VERDICT = { order: "Dibaca sebagai pesanan", remove: "Dibaca sebagai hapus item", intent: "Bukan pesanan", unclear: "Belum jelas" } as const;

/** Types a guest message, shows what the reader understood. Nothing here orders or sends anything. */
export function TrialForm({ action, stores, left }: Props) {
  const [state, formAction, pending] = useActionState(action, {});
  const remaining = state.left ?? left;
  return (
    <>
      <form action={formAction} className="summary-form" aria-label="Coba pesan tamu" aria-busy={pending}>
        <label>
          Cabang
          <select name="storeId" defaultValue={stores[0]?.id}>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Pesan tamu
          <textarea name="text" rows={3} maxLength={500} required placeholder="Contoh: kopi susu 2 sama croissant satu" />
        </label>
        <p className="admin-muted">Sisa uji coba hari ini: {remaining.toLocaleString("id-ID")}.</p>
        <div className="reports-actions">
          <button type="submit" className="admin-button" disabled={pending || remaining === 0}>
            {pending ? "Membaca…" : "Coba"}
          </button>
        </div>
      </form>
      <div role="status" aria-live="polite">
        {state.error && <p className="admin-error">{state.error}</p>}
        {state.result && (
          <div className="crm-card-inner">
            <h3>{VERDICT[state.result.verdict]}</h3>
            {state.result.intent && <p>{state.result.intent}</p>}
            {state.result.removed && state.result.removed.length > 0 && (
              <>
                <p className="admin-muted">Dihapus dari pesanan:</p>
                <ul>
                  {state.result.removed.map((name, i) => (
                    <li key={i}>{name}</li>
                  ))}
                </ul>
              </>
            )}
            {state.result.lines.length > 0 && (
              <>
                <p className="admin-muted">{state.result.mode === "add" ? "Ditambahkan ke pesanan yang ada:" : "Seluruh pesanan:"}</p>
                <ul>
                  {state.result.lines.map((l, i) => (
                    <li key={i}>
                      {l.qty}× {l.name}
                      {l.options > 0 ? `, ${l.options} pilihan` : ""}
                      {l.note ? `, catatan: ${l.note}` : ""}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {state.result.unmatched.length > 0 && <p>Tidak ditemukan di menu: {state.result.unmatched.map((u) => `“${u}”`).join(", ")}</p>}
            {state.result.usage && (
              <p className="admin-muted">
                Token: {state.result.usage.input.toLocaleString("id-ID")} masuk, {state.result.usage.output.toLocaleString("id-ID")} keluar.
              </p>
            )}
          </div>
        )}
      </div>
    </>
  );
}
