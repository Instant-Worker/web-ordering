"use client";

import { startTransition, useActionState, useId, useState } from "react";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { formatIdr } from "@/lib/ordering/cart";
import { DATE_FORMATS, type ColumnMap, type ReportKind } from "@/lib/recon/settlement";
import type { UploadState } from "@/lib/recon/upload-state";

type Action = (prev: UploadState, formData: FormData) => Promise<UploadState>;

const KIND_LABEL: Record<ReportKind, string> = { transaction_report: "Laporan transaksi", payout_report: "Payout report" };
const rp = (n: number | null) => (n === null ? "tidak ada di laporan" : formatIdr(n));

/**
 * One form, two buttons: "Pratinjau" reads the file and shows five rows without saving, "Impor" saves. Column titles
 * are plain text fields, filled from the last map used (or the assumed preset); nothing is fixed in code.
 */
export function UploadForm({ action, maps, saved, assumed }: { action: Action; maps: Record<ReportKind, ColumnMap>; saved: Record<ReportKind, boolean>; assumed: boolean }) {
  const [state, run, pending] = useActionState(action, {});
  const [kind, setKind] = useState<ReportKind>("transaction_report");
  const id = useId();
  const map = maps[kind];
  const field = (name: string, label: string, value: string, hint?: string) => (
    <label key={`${kind}-${name}`}>
      {label}
      <input name={name} defaultValue={value} autoComplete="off" aria-describedby={hint ? `${id}-${name}` : undefined} />
      {hint && (
        <small id={`${id}-${name}`} className="admin-muted">
          {hint}
        </small>
      )}
    </label>
  );
  return (
    <form
      className="recon-upload"
      aria-label="Unggah laporan Midtrans"
      aria-busy={pending}
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const data = new FormData(event.currentTarget, submitter);
        startTransition(() => run(data));
      }}
    >
      <label>
        Jenis laporan
        <select name="kind" value={kind} onChange={(e) => setKind(e.target.value as ReportKind)}>
          {(Object.keys(KIND_LABEL) as ReportKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Berkas CSV
        <input type="file" name="file" accept=".csv,text/csv" required />
      </label>
      <fieldset>
        <legend>Pemetaan kolom</legend>
        <p className="admin-muted">
          {saved[kind] ? "Pemetaan terakhir yang Anda pakai." : assumed ? "Pemetaan awal ini asumsi: nama kolom laporan Midtrans belum dipastikan dari berkas asli. Samakan dengan judul kolom di berkas Anda." : ""}
        </p>
        <div className="recon-map">
          {field("headerRow", "Baris judul kolom", String(map.headerRow), "Dihitung tanpa baris kosong.")}
          {field("orderId", "Kolom id pesanan", map.orderId ?? "", "Kunci pencocokan utama.")}
          {field("transactionId", "Kolom id transaksi", map.transactionId ?? "", "Dipakai bila tidak ada id pesanan.")}
          {field("gross", "Kolom jumlah kotor", map.gross)}
          {field("fees", "Kolom potongan", map.fees.join(", "), "Pisahkan dengan koma. Kosongkan bila laporan tidak memuat potongan.")}
          {field("net", "Kolom jumlah bersih", map.net ?? "")}
          {field("settledOn", "Kolom tanggal pencairan", map.settledOn ?? "")}
          {field("paymentType", "Kolom tipe pembayaran", map.paymentType ?? "")}
          {field("status", "Kolom status", map.status ?? "")}
          <label key={`${kind}-th`}>
            Pemisah ribuan
            <select name="thousands" defaultValue={map.thousands ?? ""}>
              <option value="">Tidak ada</option>
              <option value=".">Titik (1.234.567)</option>
              <option value=",">Koma (1,234,567)</option>
            </select>
          </label>
          <label key={`${kind}-dec`}>
            Pemisah desimal
            <select name="decimal" defaultValue={map.decimal}>
              <option value=".">Titik (1234567.00)</option>
              <option value=",">Koma (1234567,00)</option>
            </select>
          </label>
          <label key={`${kind}-df`}>
            Format tanggal
            <select name="dateFormat" defaultValue={map.dateFormat}>
              {DATE_FORMATS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
        </div>
      </fieldset>
      <div className="recon-upload-actions">
        <button type="submit" name="intent" value="preview" className="admin-button admin-button-quiet" disabled={pending}>
          Pratinjau
        </button>
        <button type="submit" name="intent" value="import" className="admin-button" disabled={pending}>
          {pending ? <ServingSpinner /> : null}Impor
        </button>
      </div>
      <div role="status" aria-live="polite">
        {state.error && <p className="admin-error">{state.error}</p>}
        {state.preview && (
          <div className="recon-result">
            <p>
              Pratinjau: {state.preview.okCount} dari {state.preview.rowCount} baris bisa dibaca, {state.preview.errorCount} rusak. Belum ada yang disimpan.
            </p>
            <ul>
              {state.preview.sample.map((r) => (
                <li key={r.row}>
                  Baris {r.row}: {r.orderId ?? r.transactionId}, kotor {rp(r.gross)}, potongan {rp(r.fee)}, bersih {rp(r.net)}, cair {r.settledOn ?? "tidak ada tanggal"}
                </li>
              ))}
            </ul>
            <ErrorList errors={state.preview.errors} />
          </div>
        )}
        {state.result && (
          <div className="recon-result">
            {state.result.duplicateAt ? (
              <p>Berkas ini sudah diunggah pada {new Date(state.result.duplicateAt).toLocaleDateString("id-ID", { dateStyle: "long" })}. Tidak ada yang berubah.</p>
            ) : (
              <p>
                Selesai: {state.result.added} baris baru, {state.result.skipped} sudah ada dan dilewati, {state.result.errorCount} rusak dari {state.result.rowCount} baris.
              </p>
            )}
            <ErrorList errors={state.result.errors} />
          </div>
        )}
      </div>
    </form>
  );
}

function ErrorList({ errors }: { errors: { row: number; reason: string }[] }) {
  if (errors.length === 0) return null;
  return (
    <ul aria-label="Baris rusak">
      {errors.map((e) => (
        <li key={e.row}>
          Baris {e.row} ditolak: {e.reason}.
        </li>
      ))}
    </ul>
  );
}
