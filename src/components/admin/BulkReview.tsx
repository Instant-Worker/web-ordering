"use client";

import { useState } from "react";
import { BULK_STATUS_LABEL, BULK_STATUS_LEGEND } from "@/lib/menu/bulk-help";
import { FIELD_LABEL, formatValue, type Names } from "@/lib/menu/bulk-edits";
import type { ApplyResult, BulkPreview } from "@/server/menu/bulk/service";

/**
 * «Tinjau perubahan» (ORD2-09, board «ROB U1» tinjau): every change with its «tadinya» value, the rows that will not be
 * saved and why, and the questions that must be answered first. Nothing is saved until «Terapkan».
 */

export interface ReviewState {
  source: "table" | "paste" | "csv" | "ai";
  preview: BulkPreview;
  /** Set when a saved AI suggestion is being reviewed. */
  suggestionId?: string;
}

export function BulkReview({
  review,
  names,
  busy,
  error,
  result,
  confirmed,
  onConfirm,
  onApply,
  onClose,
  onDiscardSuggestion,
}: {
  review: ReviewState;
  names: Names;
  busy: boolean;
  error: string | null;
  result: ApplyResult | null;
  confirmed: ReadonlySet<string>;
  onConfirm: (dishId: string) => void;
  onApply: () => void;
  onClose: () => void;
  onDiscardSuggestion?: () => void;
}) {
  const { preview } = review;
  const { summary } = preview;
  const left = summary.error + summary.skipped;
  const [understood, setUnderstood] = useState(false);
  const canApply = !busy && !result && summary.ready > 0 && (left === 0 || understood);

  return (
    <section className="bulk-review admin-panel" aria-labelledby="bulk-review-title" role="region">
      <div className="admin-panel-head">
        <h2 id="bulk-review-title">
          {review.source === "ai" ? <span className="admin-badge bulk-ai-label">Saran AI</span> : null} Tinjau perubahan
        </h2>
        <button type="button" className="admin-button admin-button-quiet" onClick={onClose}>
          Kembali ke tabel
        </button>
      </div>
      <p className="admin-muted" id="bulk-review-note">
        Belum ada yang tersimpan. {review.source === "ai" ? "Saran AI hanya mengubah ketersediaan dan kategori, tidak pernah harga. " : ""}Periksa lalu tekan Terapkan.
      </p>
      <ul className="bulk-summary" aria-label="Ringkasan">
        <li><strong>{summary.ready}</strong> {BULK_STATUS_LABEL.ready.toLowerCase()}</li>
        <li><strong>{summary.check}</strong> {BULK_STATUS_LABEL.check.toLowerCase()}</li>
        <li><strong>{summary.error}</strong> {BULK_STATUS_LABEL.error.toLowerCase()}</li>
        <li><strong>{summary.skipped}</strong> {BULK_STATUS_LABEL.skipped.toLowerCase()}</li>
        <li><strong>{summary.changes}</strong> perubahan akan disimpan</li>
      </ul>
      <details className="admin-details">
        <summary>Arti status</summary>
        <ul>
          {(Object.keys(BULK_STATUS_LEGEND) as (keyof typeof BULK_STATUS_LEGEND)[]).map((key) => (
            <li key={key}>{BULK_STATUS_LEGEND[key]}</li>
          ))}
        </ul>
      </details>

      <ul className="bulk-review-rows">
        {preview.rows.map((row) => (
          <li key={row.rowRef + (row.dishId ?? "")} className={`bulk-review-row bulk-status-${row.status}`}>
            <p className="bulk-review-name">
              <span className={`admin-badge bulk-badge bulk-badge-${row.status}`}>{BULK_STATUS_LABEL[row.status]}</span>{" "}
              <strong>{row.dishName ?? row.rowRef}</strong>
            </p>
            {row.changes.length ? (
              <ul className="bulk-changes">
                {row.changes.map((change) => (
                  <li key={`${change.field}|${change.storeId ?? ""}|${change.channel ?? ""}`}>
                    <span>
                      {FIELD_LABEL[change.field]}
                      {change.storeId ? ` ${names.stores.get(change.storeId) ?? ""} ${change.channel ?? ""}` : ""}:
                    </span>{" "}
                    <span className="bulk-was">tadinya {formatValue(change.field, change.before, names)}</span>{" "}
                    <span aria-hidden="true">→</span> <strong>{formatValue(change.field, change.after, names)}</strong>
                  </li>
                ))}
              </ul>
            ) : null}
            {row.issues.map((issue, i) => (
              <p key={i} className={row.status === "error" ? "admin-error" : "admin-warning"}>
                {issue.message}
              </p>
            ))}
            {row.status === "check" && row.dishId ? (
              <label className="admin-check">
                <input type="checkbox" checked={confirmed.has(row.dishId)} disabled={busy} onChange={() => onConfirm(row.dishId!)} />
                <span>Saya sudah memeriksa item ini</span>
              </label>
            ) : null}
          </li>
        ))}
      </ul>

      {error ? <p className="admin-error" role="alert">{error}</p> : null}
      {result ? (
        <div role="status" className="bulk-result">
          <p className="admin-saved">{result.alreadyApplied ? "Perubahan ini sudah tersimpan sebelumnya." : `${result.applied} item disimpan.`}</p>
          {result.conflicts.length ? (
            <>
              <p className="admin-warning">{result.conflicts.length} item tidak disimpan:</p>
              <ul>
                {result.conflicts.map((c) => (
                  <li key={c.rowRef}>
                    {c.rowRef}: {c.message}
                    {c.conflict ? ` Terakhir diubah ${c.conflict.by ? `oleh ${c.conflict.by}` : "oleh orang lain"} pada ${new Date(c.conflict.at).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })}.` : ""}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : (
        <div className="bulk-review-actions">
          {left > 0 ? (
            <label className="admin-check">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
              <span>Saya mengerti {left} baris di atas tidak akan disimpan</span>
            </label>
          ) : null}
          <div className="admin-actions">
            <button type="button" className="admin-button" disabled={!canApply} aria-describedby="bulk-review-note" onClick={onApply}>
              {busy ? "Menyimpan…" : `Terapkan ${summary.ready} item`}
            </button>
            {onDiscardSuggestion ? (
              <button type="button" className="admin-button admin-button-danger" disabled={busy} onClick={onDiscardSuggestion}>
                Buang saran
              </button>
            ) : null}
          </div>
          {summary.ready === 0 ? <p className="admin-muted">Belum ada baris yang siap. Perbaiki yang salah atau centang yang perlu dicek.</p> : null}
        </div>
      )}
    </section>
  );
}
