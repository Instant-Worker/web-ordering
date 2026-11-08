"use client";

import { useState, useTransition } from "react";
import { BULK_STATUS_LABEL } from "@/lib/menu/bulk-help";
import { pasteBulkAction, tableTextAction } from "@/app/admin/(app)/m/[merchant]/menu/bulk/actions";
import type { BulkRowOp } from "@/server/menu/bulk/ops";
import type { PasteColumn, PasteField, PasteResult } from "@/server/menu/bulk/paste";

const FIELD_OPTIONS: { value: PasteField | ""; label: string }[] = [
  { value: "", label: "Lewati kolom ini" },
  { value: "id", label: "id (kunci baris)" },
  { value: "name", label: "Nama" },
  { value: "nameEn", label: "Nama (English)" },
  { value: "basePrice", label: "Harga dasar" },
  { value: "isActive", label: "Tampil di menu" },
  { value: "categoryIds", label: "Kategori" },
  { value: "position", label: "Urutan" },
  { value: "sku", label: "SKU" },
  { value: "plu", label: "PLU" },
];

/** «Tempel dari spreadsheet»: paste, see how each column and row was read, correct the columns, then review. */
export function BulkPaste({ slug, onReview, onClose }: { slug: string; onReview: (ops: BulkRowOp[]) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<PasteResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const read = (mapping?: PasteColumn[]) =>
    start(async () => {
      setError(null);
      const answer = await pasteBulkAction(slug, text, mapping);
      if (answer.ok) setResult(answer.data);
      else {
        setResult(null);
        setError(answer.error);
      }
    });

  const remap = (index: number, field: PasteField | "") => {
    if (!result) return;
    read(result.mapping.map((c) => (c.index === index ? { ...c, field: field || null } : c)));
  };

  const copyTable = () =>
    start(async () => {
      const answer = await tableTextAction(slug);
      if (!answer.ok) return setError(answer.error);
      try {
        await navigator.clipboard.writeText(answer.data);
        setNote("Tabel disalin. Tempel di Sheets atau Excel.");
      } catch {
        setText(answer.data);
        setNote("Tabel ditaruh di kotak di bawah. Pilih semua lalu salin.");
      }
    });

  const bad = result?.rows.filter((r) => r.status === "error").length ?? 0;
  const skipped = result?.rows.filter((r) => r.status === "skipped").length ?? 0;

  return (
    <section className="bulk-paste admin-panel" aria-labelledby="bulk-paste-title">
      <div className="admin-panel-head">
        <h2 id="bulk-paste-title">Tempel dari spreadsheet</h2>
        <button type="button" className="admin-button admin-button-quiet" onClick={onClose}>
          Tutup
        </button>
      </div>
      <p className="admin-muted">
        Salin tabel menu dari sini ke Sheets atau Excel, ubah selnya, lalu tempel lagi. Baris pertama berisi judul kolom. Sel kosong tidak mengubah apa-apa. Belum ada yang tersimpan.
      </p>
      <p>
        <button type="button" className="admin-button admin-button-quiet" disabled={pending} onClick={copyTable}>
          Salin tabel untuk spreadsheet
        </button>
      </p>
      {note ? <p role="status" className="admin-saved">{note}</p> : null}
      <label className="bulk-paste-label" htmlFor="bulk-paste-text">Tempelan dari spreadsheet</label>
      <textarea id="bulk-paste-text" className="bulk-paste-text" rows={6} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      <p>
        <button type="button" className="admin-button" disabled={pending || !text.trim()} onClick={() => read()}>
          {pending ? "Membaca…" : "Baca tempelan"}
        </button>
      </p>
      {error ? <p className="admin-error" role="alert">{error}</p> : null}

      {result ? (
        <div aria-live="polite">
          <h3>Cocokkan kolom</h3>
          <table className="bulk-map">
            <thead>
              <tr><th scope="col">Judul di tempelan</th><th scope="col">Dibaca sebagai</th></tr>
            </thead>
            <tbody>
              {result.mapping.map((column) => (
                <tr key={column.index}>
                  <th scope="row">{column.title || `Kolom ${column.index + 1}`}</th>
                  <td>
                    {column.field === "storePrice" || column.field === "isAvailable" ? (
                      <span>{column.field === "storePrice" ? "Harga cabang" : "Ketersediaan cabang"}</span>
                    ) : (
                      <select aria-label={`Kolom ${column.title}`} value={column.field ?? ""} disabled={pending} onChange={(e) => remap(column.index, e.target.value as PasteField | "")}>
                        {FIELD_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.warnings.map((w) => <p key={w} className="admin-warning">{w}</p>)}

          <h3>Baris</h3>
          <p className="admin-muted">
            {result.ops.length} siap ditinjau, {bad} salah, {skipped} dilewati. Baris yang salah tidak ikut disimpan dan tidak menghalangi baris lain.
          </p>
          <ul className="bulk-paste-rows">
            {result.rows.map((row) => (
              <li key={row.rowRef} className={`bulk-status-${row.status}`}>
                <span className={`admin-badge bulk-badge bulk-badge-${row.status}`}>{BULK_STATUS_LABEL[row.status]}</span> Baris {row.sheetRow}
                {row.issues.map((issue, i) => <span key={i} className="bulk-paste-issue"> {issue.message}</span>)}
              </li>
            ))}
          </ul>
          <button type="button" className="admin-button" disabled={result.ops.length === 0} onClick={() => onReview(result.ops)}>
            Tinjau perubahan ({result.ops.length} item)
          </button>
        </div>
      ) : null}
    </section>
  );
}
