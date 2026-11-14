"use client";

import { X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import type { ActionState } from "./action-state";
import { ActionForm, ActionStateContext, SubmitButton } from "./ActionForm";

/** The Servana Pay history and manual refund queue of Studio (design board 13 Nov 2026, "Studio Servana Pay"). */

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;
/** A server action taking the store slug and the row id first. It is passed as the action itself: a Server Component cannot hand a client one a plain function. */
type SlugAction = (slug: string, id: string, state: ActionState, formData: FormData) => Promise<ActionState>;
type Chip = { label: string; tone: "ok" | "wait" | "back" | "fail" };

const rupiah = (n: number) => `Rp${n.toLocaleString("id-ID")}`;

const TONE = { ok: "success", wait: "warning", back: "primary", fail: "danger" } as const;

export function StatusChip({ chip }: { chip: Chip }) {
  return <span className="studio-chip" data-tone={TONE[chip.tone]}>{chip.label}</span>;
}

export function HistoryFilters({ ranges, statuses, range, status }: { ranges: readonly { value: string; label: string }[]; statuses: readonly { value: string; label: string }[]; range: string; status: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const go = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    next.delete("cursor");
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`?${next}`);
  };
  return (
    <div className="studio-pay-filters">
      <Select value={range} onValueChange={(v) => go("range", v)} options={ranges.map((r) => ({ value: r.value, label: r.label }))} aria-label="Rentang waktu" className="studio-select" contentClassName="studio-select-list" itemClassName="studio-select-item" />
      <Select value={status} onValueChange={(v) => go("status", v)} options={statuses.map((s) => ({ value: s.value, label: s.label }))} aria-label="Status" className="studio-select" contentClassName="studio-select-list" itemClassName="studio-select-item" />
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog onClose={onClose} scrimClassName="studio-modal-scrim" className="studio-modal">
      <header className="studio-modal-head">
        <DialogTitle asChild>
          <h2>{title}</h2>
        </DialogTitle>
        <button type="button" className="studio-modal-close" aria-label="Tutup" onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      {children}
    </Dialog>
  );
}

export interface PaymentView {
  id: string;
  when: string;
  order: string;
  method: string;
  amount: number;
  /** What the gateway took; differs from `amount` on an overpayment. */
  paid: number;
  chip: Chip;
  cancelText: string | null;
  refunded: number;
  refundable: number;
  qris: boolean;
}

export function PaymentRows({ rows, canRefund, slug, refund }: { rows: PaymentView[]; canRefund: boolean; slug: string; refund: SlugAction }) {
  const [open, setOpen] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const shown = rows.find((r) => r.id === open) ?? null;
  return (
    <>
      <div className="studio-stock-history-wrap" tabIndex={0} role="region" aria-label="Riwayat pembayaran">
        <table className="studio-stock-history studio-pay-table">
          <thead>
            <tr>
              <th scope="col">Waktu</th>
              <th scope="col">Pesanan</th>
              <th scope="col">Metode</th>
              <th scope="col" className="studio-stock-num">Jumlah</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td data-label="Waktu">{r.when}</td>
                <td data-label="Pesanan">
                  <button type="button" className="studio-link-button" aria-label={`Rincian pembayaran ${r.order}`} onClick={(e) => { opener.current = e.currentTarget; setOpen(r.id); }}>
                    {r.order}
                  </button>
                </td>
                <td data-label="Metode">{r.method}</td>
                <td className="studio-stock-num" data-label="Jumlah">{rupiah(r.amount)}</td>
                <td data-label="Status"><StatusChip chip={r.chip} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown ? <PaymentDialog row={shown} canRefund={canRefund} action={refund.bind(null, slug, shown.id)} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

const REASONS = ["Pesanan dibatalkan", "Salah pesanan", "Bayar dua kali", "Pesanan tidak bisa dibuat", "Lainnya"];

/** Calls `onSaved` once per saved answer of the surrounding form. */
function RenewKey({ onSaved }: { onSaved: () => void }) {
  const { saved } = useContext(ActionStateContext);
  const seen = useRef(saved);
  useEffect(() => {
    if (saved && saved !== seen.current) onSaved();
    seen.current = saved;
  });
  return null;
}

function PaymentDialog({ row, canRefund, action, onClose }: { row: PaymentView; canRefund: boolean; action: Action; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState(String(row.refundable));
  // One key per request: a double tap on "Ajukan refund" is the same refund. It is renewed after each saved refund, so the next one is a new request.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const amountId = useId();
  const reasonId = useId();
  const canAsk = canRefund && row.refundable > 0;
  return (
    <Modal title={`Pembayaran ${row.order}`} onClose={onClose}>
      <dl className="studio-modal-facts">
        <div><dt>Status</dt><dd><StatusChip chip={row.chip} /></dd></div>
        {row.cancelText ? <div><dt>Keterangan</dt><dd>{row.cancelText}</dd></div> : null}
        <div><dt>Jumlah</dt><dd>{rupiah(row.amount)}</dd></div>
        {row.paid !== row.amount ? <div><dt>Diterima gateway</dt><dd>{rupiah(row.paid)}</dd></div> : null}
        <div><dt>Metode</dt><dd>{row.method}</dd></div>
        <div><dt>Refund</dt><dd>{rupiah(row.refunded)}</dd></div>
      </dl>
      {canAsk ? (
        <ActionForm action={action} className="studio-modal-form" aria-label={`Refund pembayaran ${row.order}`}>
          <input type="hidden" name="key" value={key} />
          <RenewKey onSaved={() => setKey(crypto.randomUUID())} />
          <input type="hidden" name="reason" value={reason} />
          <label htmlFor={amountId}>Jumlah refund</label>
          <input id={amountId} name="amount" inputMode="numeric" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} aria-describedby={`${amountId}-hint`} />
          <small id={`${amountId}-hint`} className="admin-muted">Paling banyak {rupiah(row.refundable)}.</small>
          <span id={reasonId}>Alasan</span>
          <Select value={reason} onValueChange={setReason} options={REASONS.map((r) => ({ value: r, label: r }))} placeholder="Pilih alasan" aria-labelledby={reasonId} className="studio-select" contentClassName="studio-select-list" itemClassName="studio-select-item" />
          {row.qris ? <small className="admin-muted">QRIS tidak bisa dikembalikan otomatis. Pengembalian masuk antrean untuk ditransfer manual.</small> : null}
          <footer className="studio-modal-foot">
            <button type="button" className="admin-button admin-button-quiet" onClick={onClose}>Tutup</button>
            <SubmitButton variant="danger">Ajukan refund</SubmitButton>
          </footer>
        </ActionForm>
      ) : (
        <footer className="studio-modal-foot">
          {!canRefund && row.refundable > 0 ? <small className="admin-muted">Akun Anda tidak punya izin mengajukan refund.</small> : null}
          <button type="button" className="admin-button admin-button-quiet" onClick={onClose}>Tutup</button>
        </footer>
      )}
    </Modal>
  );
}

export interface QueueView {
  id: string;
  order: string;
  amount: number;
  paid: number;
  when: string;
  done: { when: string; by: string | null; note: string | null } | null;
}

export function RefundQueue({ rows, canComplete, slug, complete }: { rows: QueueView[]; canComplete: boolean; slug: string; complete: SlugAction }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = rows.find((r) => r.id === open) ?? null;
  return (
    <>
      <div className="studio-stock-history-wrap" tabIndex={0} role="region" aria-label="Antrean refund manual">
        <table className="studio-stock-history studio-pay-table">
          <thead>
            <tr>
              <th scope="col">Pesanan</th>
              <th scope="col" className="studio-stock-num">Jumlah</th>
              <th scope="col">Diajukan</th>
              <th scope="col">Status</th>
              <th scope="col"><span className="sr-only">Tindakan</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td data-label="Pesanan">{r.order}</td>
                <td className="studio-stock-num" data-label="Jumlah">
                  {rupiah(r.amount)}
                  {r.amount < r.paid ? <><br /><small className="admin-muted">dari {rupiah(r.paid)}</small></> : null}
                </td>
                <td data-label="Diajukan">{r.when}</td>
                <td data-label="Status">
                  {r.done ? (
                    <>
                      <StatusChip chip={{ label: "Selesai", tone: "ok" }} />
                      <br />
                      <small className="admin-muted">{r.done.when}{r.done.by ? ` oleh ${r.done.by}` : ""}</small>
                      {r.done.note ? <><br /><small className="admin-muted">{r.done.note}</small></> : null}
                    </>
                  ) : (
                    <StatusChip chip={{ label: "Perlu transfer", tone: "wait" }} />
                  )}
                </td>
                <td data-label="Tindakan">
                  {!r.done && canComplete ? (
                    <button type="button" className="admin-button" aria-label={`Tandai selesai refund ${r.order}`} onClick={() => setOpen(r.id)}>Tandai selesai</button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown ? <CompleteDialog row={shown} action={complete.bind(null, slug, shown.id)} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function CompleteDialog({ row, action, onClose }: { row: QueueView; action: Action; onClose: () => void }) {
  const [key] = useState(() => crypto.randomUUID());
  const noteId = useId();
  return (
    <Modal title="Tandai refund selesai" onClose={onClose}>
      <ActionForm action={action} className="studio-modal-form" aria-label={`Tandai selesai refund ${row.order}`}>
        <input type="hidden" name="key" value={key} />
        <p>Pesanan {row.order}, {rupiah(row.amount)}. Pastikan uang sudah ditransfer ke tamu di luar Servana.</p>
        <label htmlFor={noteId}>Catatan transfer (opsional)</label>
        <input id={noteId} name="note" maxLength={200} autoComplete="off" spellCheck={false} placeholder="Contoh: referensi transfer, tanpa nomor lengkap" aria-describedby={`${noteId}-hint`} />
        <small id={`${noteId}-hint`} className="admin-muted">Jangan tulis nomor rekening atau e-wallet. Waktu dan nama Anda tercatat otomatis.</small>
        <footer className="studio-modal-foot">
          <button type="button" className="admin-button admin-button-quiet" onClick={onClose}>Batal</button>
          <SubmitButton>Tandai selesai</SubmitButton>
        </footer>
      </ActionForm>
    </Modal>
  );
}
