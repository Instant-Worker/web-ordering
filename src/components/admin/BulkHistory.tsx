"use client";

import { useState, useTransition } from "react";
import { discardAiSuggestionAction, openAiSuggestionAction, undoBulkBatchAction } from "@/app/admin/(app)/m/[merchant]/menu/bulk/actions";
import type { BulkRowOp } from "@/server/menu/bulk/ops";
import type { AiSuggestion } from "@/server/menu/bulk/suggestions";
import type { BulkPreview } from "@/server/menu/bulk/service";
import type { BulkBatchEntry, UndoResult } from "@/server/menu/bulk/undo";

const SOURCE_LABEL: Record<BulkBatchEntry["source"], string> = { table: "Tabel", paste: "Tempel", csv: "File", ai: "Saran AI", undo: "Pembatalan" };
const when = (iso: string) => new Date(iso).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });

/** «Riwayat perubahan massal» with Batalkan, and the AI suggestions waiting for a person to look at them. */
export function BulkHistory({
  slug,
  batches,
  suggestions,
  canUndo,
  onOpenSuggestion,
  onChanged,
}: {
  slug: string;
  batches: BulkBatchEntry[];
  suggestions: AiSuggestion[];
  canUndo: boolean;
  onOpenSuggestion: (suggestion: { id: string; ops: BulkRowOp[]; preview: BulkPreview }) => void;
  onChanged: () => void;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string; skipped?: UndoResult["skippedRows"] } | null>(null);
  const [pending, start] = useTransition();

  const undo = (id: string) =>
    start(async () => {
      const answer = await undoBulkBatchAction(slug, id, crypto.randomUUID());
      setAsking(null);
      if (!answer.ok) return setMessage({ kind: "error", text: answer.error });
      setMessage({ kind: "ok", text: `${answer.data.undoneRows} item dikembalikan.${answer.data.skippedRows.length ? ` ${answer.data.skippedRows.length} item dilewati karena sudah berubah lagi.` : ""}`, skipped: answer.data.skippedRows });
      onChanged();
    });

  const open = (id: string) =>
    start(async () => {
      const answer = await openAiSuggestionAction(slug, id);
      if (!answer.ok) return setMessage({ kind: "error", text: answer.error });
      onOpenSuggestion(answer.data);
    });

  const discard = (id: string) =>
    start(async () => {
      const answer = await discardAiSuggestionAction(slug, id);
      if (!answer.ok) return setMessage({ kind: "error", text: answer.error });
      setMessage({ kind: "ok", text: "Saran dibuang." });
      onChanged();
    });

  return (
    <section className="bulk-history admin-panel" aria-labelledby="bulk-history-title">
      <h2 id="bulk-history-title">Riwayat dan saran</h2>
      {message ? (
        <div role={message.kind === "error" ? "alert" : "status"}>
          <p className={message.kind === "error" ? "admin-error" : "admin-saved"}>{message.text}</p>
          {message.skipped?.length ? <ul>{message.skipped.map((s) => <li key={s.rowRef}>{s.rowRef}: {s.message}{s.conflict ? ` Terakhir diubah ${s.conflict.by ? `oleh ${s.conflict.by}` : "oleh orang lain"} pada ${when(s.conflict.at)}.` : ""}</li>)}</ul> : null}
        </div>
      ) : null}

      <h3>Saran AI</h3>
      {suggestions.length === 0 ? (
        <p className="admin-muted">Tidak ada saran. Saran dari AI muncul di sini, berlaku 7 hari, dan hanya mengubah ketersediaan dan kategori.</p>
      ) : (
        <ul className="bulk-list">
          {suggestions.map((s) => (
            <li key={s.id}>
              <span className="admin-badge bulk-ai-label">Saran AI</span> {s.rowCount} item, {s.changeCount} perubahan. Berlaku sampai {when(s.expiresAt)}.{" "}
              <button type="button" className="admin-button admin-button-quiet" disabled={pending} onClick={() => open(s.id)}>Buka dan tinjau</button>{" "}
              <button type="button" className="admin-button admin-button-quiet" disabled={pending} onClick={() => discard(s.id)}>Buang</button>
            </li>
          ))}
        </ul>
      )}

      <h3>Riwayat perubahan massal</h3>
      {batches.length === 0 ? (
        <p className="admin-muted">Belum ada perubahan massal.</p>
      ) : (
        <ul className="bulk-list">
          {batches.map((b) => (
            <li key={b.id}>
              <strong>{when(b.at)}</strong> · {b.by ?? "Admin"} · {SOURCE_LABEL[b.source]} · {b.rowCount} item, {b.changeCount} perubahan
              {b.status === "undone" ? <span className="admin-badge"> Sudah dibatalkan</span> : null}
              {b.undoable && canUndo ? (
                asking === b.id ? (
                  <span role="group" aria-label="Konfirmasi batalkan">
                    {" "}Kembalikan {b.rowCount} item ke nilai sebelumnya?{" "}
                    <button type="button" className="admin-button admin-button-danger" disabled={pending} onClick={() => undo(b.id)}>Ya, batalkan</button>{" "}
                    <button type="button" className="admin-button admin-button-quiet" onClick={() => setAsking(null)}>Tidak</button>
                  </span>
                ) : (
                  <>{" "}<button type="button" className="admin-button admin-button-quiet" disabled={pending} onClick={() => setAsking(b.id)}>Batalkan</button></>
                )
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <p className="admin-muted">Batalkan hanya mengembalikan yang belum diubah lagi oleh orang lain.</p>
    </section>
  );
}
