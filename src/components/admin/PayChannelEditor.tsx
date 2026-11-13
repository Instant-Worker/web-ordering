"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ArrowUp, Banknote, Building2, CreditCard, GripVertical, QrCode, Wallet } from "lucide-react";
import { CASHAC_REQUIRED_MESSAGE, PAY_CHANNEL_INFO, type PayChannel, type PayChannelSetting } from "@/lib/payments/pay-channels";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const ICONS: Record<PayChannel, typeof QrCode> = { qris: QrCode, pay_at_counter: Banknote, virtual_account: Building2, ewallet: Wallet, card: CreditCard };

interface Props {
  saveAction: Action;
  copyAction: Action;
  storeId: string;
  storeName: string;
  channels: PayChannelSetting[];
  /** Channels that can be switched on today; the rest read "Belum tersedia". */
  available: PayChannel[];
  otherStores: { id: string; name: string }[];
}

/**
 * Studio's payment channels of one store (PAY-10b, R-PCH-01..08). Rows move by dragging the handle, by
 * the handle's arrow keys, or by the Naik and Turun buttons; the guest preview follows the list. Nothing
 * is stored until "Simpan"; "Batalkan" brings back what is stored.
 */
export function PayChannelEditor({ saveAction, copyAction, storeId, storeName, channels, available, otherStores }: Props) {
  const isAvailable = (c: PayChannel) => available.includes(c);
  const [rows, setRows] = useState(channels);
  const [message, setMessage] = useState("");
  const [dragging, setDragging] = useState<PayChannel | null>(null);
  const [targets, setTargets] = useState<string[]>([]);
  const items = useRef(new Map<PayChannel, HTMLLIElement>());

  const live = rows.filter((r) => isAvailable(r.channel));
  const unavailable = rows.filter((r) => !isAvailable(r.channel));
  const dirty = rows.map((r) => `${r.channel}:${r.enabled}`).join() !== channels.map((r) => `${r.channel}:${r.enabled}`).join();
  const name = (c: PayChannel) => PAY_CHANNEL_INFO[c].name;
  const setLive = (next: PayChannelSetting[]) => setRows([...next, ...unavailable]);

  function move(channel: PayChannel, by: -1 | 1) {
    const from = live.findIndex((r) => r.channel === channel);
    const to = from + by;
    if (from < 0 || to < 0 || to >= live.length) return;
    const next = [...live];
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    setLive(next);
    setMessage(`${name(channel)}, urutan ${to + 1} dari ${next.length}.`);
  }

  function toggle(channel: PayChannel, enabled: boolean) {
    if (!enabled && channel === "pay_at_counter") {
      setMessage(CASHAC_REQUIRED_MESSAGE);
      return;
    }
    setMessage("");
    setRows(rows.map((r) => (r.channel === channel ? { ...r, enabled } : r)));
  }

  function startDrag(channel: PayChannel, event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    setDragging(channel);
    const onMove = (e: PointerEvent) => {
      setRows((current) => {
        const liveNow = current.filter((r) => isAvailable(r.channel));
        const from = liveNow.findIndex((r) => r.channel === channel);
        let to = from;
        liveNow.forEach((r, i) => {
          const rect = items.current.get(r.channel)?.getBoundingClientRect();
          if (rect && e.clientY >= rect.top && e.clientY <= rect.bottom) to = i;
        });
        if (to === from) return current;
        const next = [...liveNow];
        const [row] = next.splice(from, 1);
        next.splice(to, 0, row);
        return [...next, ...current.filter((r) => !isAvailable(r.channel))];
      });
    };
    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      setDragging(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function handleKeys(channel: PayChannel, event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    move(channel, event.key === "ArrowUp" ? -1 : 1);
    const handle = event.currentTarget;
    requestAnimationFrame(() => handle.focus());
  }

  const preview = live.filter((r) => r.enabled);
  // The copy takes what is stored, not what is moved on screen, so its summary reads the props.
  const summary = channels.filter((r) => r.enabled && isAvailable(r.channel)).map((r) => name(r.channel)).join(", ");

  return (
    <div className="studio-pay-channels">
      <ActionForm action={saveAction} className="studio-pay-channels-form" aria-label={`Cara bayar ${storeName}`}>
        <input type="hidden" name="storeId" value={storeId} />
        <input type="hidden" name="list" value={JSON.stringify([...live, ...unavailable])} />
        <ol className="studio-pay-channel-list">
          {live.map((row, index) => {
            const Icon = ICONS[row.channel];
            return (
              <li key={row.channel} ref={(el) => { if (el) items.current.set(row.channel, el); else items.current.delete(row.channel); }} className="studio-pay-channel-row" data-dragging={dragging === row.channel || undefined}>
                <button type="button" className="studio-method-order-handle" aria-label={`Geser ${name(row.channel)}, urutan ${index + 1} dari ${live.length}`} disabled={live.length < 2} onPointerDown={(e) => startDrag(row.channel, e)} onKeyDown={(e) => handleKeys(row.channel, e)}>
                  <GripVertical size={18} aria-hidden="true" />
                </button>
                <span className="studio-pay-channel-icon" aria-hidden="true"><Icon size={20} /></span>
                <span className="studio-pay-channel-text">
                  <strong>{name(row.channel)}</strong>
                  <small>{PAY_CHANNEL_INFO[row.channel].hint}</small>
                </span>
                <span className="studio-order-buttons">
                  <button type="button" className="admin-button admin-button-quiet" aria-label={`Naikkan ${name(row.channel)}`} disabled={index === 0} onClick={() => move(row.channel, -1)}><ArrowUp size={16} aria-hidden="true" /> Naik</button>
                  <button type="button" className="admin-button admin-button-quiet" aria-label={`Turunkan ${name(row.channel)}`} disabled={index === live.length - 1} onClick={() => move(row.channel, 1)}><ArrowDown size={16} aria-hidden="true" /> Turun</button>
                </span>
                <label className="studio-pay-channel-switch">
                  <input type="checkbox" role="switch" checked={row.enabled} disabled={row.channel === "pay_at_counter"} onChange={(e) => toggle(row.channel, e.target.checked)} />
                  <span>{row.channel === "pay_at_counter" ? "Selalu aktif" : row.enabled ? "Aktif" : "Nonaktif"}<span className="admin-visually-hidden">: {name(row.channel)}</span></span>
                </label>
              </li>
            );
          })}
          {unavailable.map((row) => {
            const Icon = ICONS[row.channel];
            return (
              <li key={row.channel} className="studio-pay-channel-row" data-unavailable>
                <span className="studio-pay-channel-icon" aria-hidden="true"><Icon size={20} /></span>
                <span className="studio-pay-channel-text">
                  <strong>{name(row.channel)} <span className="studio-chip">Belum tersedia</span></strong>
                  <small>{PAY_CHANNEL_INFO[row.channel].hint}</small>
                </span>
                <label className="studio-pay-channel-switch">
                  <input type="checkbox" role="switch" checked={false} disabled readOnly aria-label={`${name(row.channel)}, belum tersedia`} />
                </label>
              </li>
            );
          })}
        </ol>
        <p className={message === CASHAC_REQUIRED_MESSAGE ? "admin-error" : "admin-muted"} role="status" aria-live="polite">{message}</p>
        <div className="studio-form-actions">
          <SubmitButton disabled={!dirty}>Simpan</SubmitButton>
          <button type="button" className="admin-button admin-button-quiet" disabled={!dirty} onClick={() => { setRows(channels); setMessage(""); }}>Batalkan</button>
        </div>
        <p className="admin-muted">Perubahan hanya berlaku untuk pembayaran baru. Pembayaran yang sedang menunggu tidak berubah.</p>
      </ActionForm>

      <aside className="studio-pay-preview" aria-label="Pratinjau layar tamu">
        <h3>Pratinjau layar tamu</h3>
        <p className="admin-muted">Hanya cara bayar yang aktif. Teratas jadi pilihan awal.</p>
        <ul>
          {preview.map((row, index) => {
            const Icon = ICONS[row.channel];
            return (
              <li key={row.channel} data-selected={index === 0 || undefined}>
                <span className="studio-pay-channel-icon" aria-hidden="true"><Icon size={20} /></span>
                <span><strong>{name(row.channel)}</strong><small>{PAY_CHANNEL_INFO[row.channel].hint}</small></span>
              </li>
            );
          })}
        </ul>
      </aside>

      {otherStores.length > 0 && (
        <details className="studio-pay-copy">
          <summary>Salin ke toko lain</summary>
          <ActionForm action={copyAction} aria-label={`Salin cara bayar ${storeName} ke toko lain`} confirm="Pengaturan cara bayar toko tujuan akan ditimpa. Lanjutkan?">
            <input type="hidden" name="fromStoreId" value={storeId} />
            <fieldset>
              <legend>Toko tujuan</legend>
              {otherStores.map((s) => (
                <label key={s.id} className="studio-check">
                  <input type="checkbox" name="toStoreId" value={s.id} checked={targets.includes(s.id)} onChange={(e) => setTargets(e.target.checked ? [...targets, s.id] : targets.filter((t) => t !== s.id))} />
                  {s.name}
                </label>
              ))}
            </fieldset>
            <p className="admin-muted" aria-live="polite">
              {targets.length ? `Akan menimpa ${targets.length} toko dengan pengaturan yang tersimpan di ${storeName}: ${summary || "belum ada cara bayar aktif"}. Perubahan yang belum disimpan tidak ikut.` : "Pilih toko tujuan untuk melihat apa yang akan ditimpa."}
            </p>
            <SubmitButton disabled={!targets.length}>Salin</SubmitButton>
          </ActionForm>
        </details>
      )}
    </div>
  );
}
