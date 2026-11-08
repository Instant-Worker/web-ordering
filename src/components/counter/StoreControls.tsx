"use client";

import { useState } from "react";
import { ServingLoader } from "@/components/motion/ServingLoader";
import { CHANNEL_NAME, CLOSE_OPTIONS, closeBody, isLastChannel, switchable } from "@/lib/counter/store-controls";
import type { StoreChannel, StoreConfigView } from "@/lib/counter/types";
import { useCounter } from "./CounterProvider";
import { timeOf } from "./format";
import { Sheet } from "./Sheet";
import { useBusy } from "./useBusy";
import { useResource } from "./useResource";

/*
 * Buka tutup toko dan cara pesan (KSR-07, keputusan 15). "Tutup toko sementara" stops guests ordering by
 * themselves (`PATCH store-config`); a channel switch (`PUT store-config/channels/:channel`) refuses new
 * orders on that way of ordering, the till's own included. Orders already placed are not touched. Both are
 * online only, for `store.write`, and written to the audit log with this device. The manager's PIN of
 * decision 24 is not asked: the server takes neither of these with an approval (ADR-057 covers void,
 * cancel and discount), so the permission is the gate. See docs/plans/2026-11-08-ksr-ui.md.
 */
export function StoreControls() {
  const { client, snapshot, online, attempt, notify, refresh } = useCounter();
  const { data, reload } = useResource<StoreConfigView>("store-config");
  const [config, setConfig] = useState<StoreConfigView | null>(null);
  const [closing, setClosing] = useState(false);
  const [until, setUntil] = useState("60");
  const [switching, setSwitching] = useState<StoreChannel | null>(null);
  const { busy, guard } = useBusy();
  const current = config ?? data;
  if (!current) return <ServingLoader scene="cloche" size="md" label="Memuat pengaturan toko…" />;
  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";

  const apply = async (send: () => Promise<StoreConfigView>, done: string) => {
    const next = await guard(() => attempt(send));
    if (!next) return false;
    setConfig(next);
    notify("success", done);
    reload();
    await refresh().catch(() => undefined);
    return true;
  };

  const open = () => apply(() => client.send<StoreConfigView>("PATCH", "store-config", { isPaused: false }), "Toko dibuka lagi. Tamu bisa memesan.");
  const close = async () => {
    const minutes = CLOSE_OPTIONS.find((o) => o.id === until)?.minutes ?? null;
    if (await apply(() => client.send<StoreConfigView>("PATCH", "store-config", closeBody(minutes, Date.now())), "Toko ditutup sementara.")) setClosing(false);
  };
  const setChannel = async (channel: StoreChannel, isEnabled: boolean) => {
    const name = CHANNEL_NAME[channel];
    if (await apply(() => client.send<StoreConfigView>("PUT", `store-config/channels/${channel}`, { isEnabled }), isEnabled ? `${name} dinyalakan.` : `${name} dimatikan.`)) setSwitching(null);
  };

  const channels = switchable(current);
  const lastOn = switching ? isLastChannel(current, switching) : false;
  return (
    <div className="c-stack">
      {!online ? (
        <p className="c-notice-inline" role="status">
          Internet mati. Buka tutup toko dan cara pesan hanya bisa diubah saat online.
        </p>
      ) : null}

      <section className="c-card c-stack" aria-labelledby="store-state">
        <h2 id="store-state">Buka atau tutup</h2>
        <p className={`c-store-state${current.isPaused ? " c-store-state-closed" : ""}`} role="status">
          <span className="c-live-dot" aria-hidden="true" />
          {current.isPaused
            ? current.pausedUntil
              ? `Tutup sementara sampai ${timeOf(current.pausedUntil, tz)}`
              : "Tutup sementara, sampai dibuka lagi"
            : "Buka, tamu bisa memesan sendiri"}
        </p>
        <p className="c-muted">Saat tutup, tamu tidak bisa memesan sendiri dari ponselnya. Pesanan yang sudah masuk tetap jalan dan kasir tetap bisa menjual.</p>
        {current.isPaused ? (
          <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={busy || !online} onClick={() => void open()}>
            {busy ? "Membuka…" : "Buka toko lagi"}
          </button>
        ) : (
          <button type="button" className="c-btn c-btn-ghost c-btn-xl" disabled={busy || !online} onClick={() => setClosing(true)}>
            Tutup toko sementara
          </button>
        )}
      </section>

      <section className="c-card c-stack" aria-labelledby="store-channels">
        <h2 id="store-channels">Cara pesan</h2>
        <p className="c-muted">Matikan satu cara pesan bila tidak dilayani sekarang. Pesanan baru lewat cara itu ditolak, kasir ini juga. Pesanan yang sudah masuk tidak berubah.</p>
        <ul className="c-rows">
          {channels.map(({ channel, isEnabled }) => (
            <li key={channel} className="c-row c-row-flat c-channel-row">
              <span className="c-row-main">
                <strong>{CHANNEL_NAME[channel]}</strong>
                <span>{isEnabled ? "Menerima pesanan" : "Dimatikan"}</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={isEnabled}
                aria-label={`${CHANNEL_NAME[channel]}, ${isEnabled ? "menerima pesanan" : "dimatikan"}`}
                className="c-toggle"
                disabled={busy || !online}
                onClick={() => (isEnabled ? setSwitching(channel) : void setChannel(channel, true))}
              />
            </li>
          ))}
        </ul>
      </section>

      {closing ? (
        <Sheet
          title="Tutup toko sementara?"
          onClose={() => !busy && setClosing(false)}
          footer={
            <>
              <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={() => setClosing(false)}>
                Batal
              </button>
              <button type="button" className="c-btn c-btn-primary" disabled={busy || !online} onClick={() => void close()}>
                {busy ? "Menutup…" : "Tutup toko"}
              </button>
            </>
          }
        >
          <fieldset className="c-sound-list">
            <legend>Tutup berapa lama</legend>
            {CLOSE_OPTIONS.map((o) => (
              <label key={o.id} className="c-sound-option">
                <input type="radio" name="close-for" value={o.id} checked={until === o.id} onChange={() => setUntil(o.id)} />
                <span>{o.label}</span>
              </label>
            ))}
          </fieldset>
          <p className="c-muted">Tamu tidak bisa memesan sendiri selama tutup. Pesanan yang sudah masuk tetap jalan.</p>
        </Sheet>
      ) : null}

      {switching ? (
        <Sheet
          title={`Matikan ${CHANNEL_NAME[switching]}?`}
          onClose={() => !busy && setSwitching(null)}
          footer={
            <>
              <button type="button" className="c-btn c-btn-ghost" disabled={busy} onClick={() => setSwitching(null)}>
                Batal
              </button>
              <button type="button" className="c-btn c-btn-danger" disabled={busy || !online} onClick={() => void setChannel(switching, false)}>
                {busy ? "Mematikan…" : `Matikan ${CHANNEL_NAME[switching]}`}
              </button>
            </>
          }
        >
          <div className="c-stack">
            <p>Pesanan baru lewat {CHANNEL_NAME[switching].toLowerCase()} ditolak, dari tamu maupun dari kasir ini. Pesanan yang sudah masuk tidak berubah.</p>
            {lastOn ? <p className="c-error">Ini cara pesan terakhir yang menyala. Setelah dimatikan, toko tidak menerima pesanan baru.</p> : null}
            <p className="c-muted">Tetap mati sampai Anda menyalakannya lagi dari sini.</p>
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}
