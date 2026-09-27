"use client";

import { ORDER_SOUNDS, playSound, type OrderSound } from "@/lib/counter/sounds";
import { useCounter } from "./CounterProvider";
import { Sheet } from "./Sheet";

/**
 * This device's settings: whether a guest's order prints by itself, and the sounds (the chime for a
 * guest's order with a preview, the offline alarm, the volume).
 */
export function SettingsSheet({ onClose }: { onClose: () => void }) {
  const { sounds, setSounds } = useCounter();
  const choose = (orderSound: OrderSound) => {
    setSounds({ ...sounds, orderSound });
    playSound(orderSound, sounds.volume);
  };

  return (
    <Sheet title="Pengaturan" onClose={onClose}>
      <div className="c-stack">
        <h3 className="c-settings-head">Cetak</h3>
        <label className="c-switch">
          <input
            type="checkbox"
            checked={sounds.autoPrintIncoming}
            onChange={(e) => setSounds({ ...sounds, autoPrintIncoming: e.target.checked, autoPrintSince: e.target.checked ? Date.now() : sounds.autoPrintSince })}
          />
          <span>
            Cetak otomatis pesanan masuk
            <small className="c-muted">
              {sounds.autoPrintIncoming
                ? "Tiket dapur pesanan tamu langsung dicetak."
                : "Tiket dapur pesanan tamu menunggu di Printer › Antrean cetak sampai Anda tekan Cetak."}
            </small>
          </span>
        </label>
        <h3 className="c-settings-head">Suara</h3>
        <label className="c-switch">
          <input type="checkbox" checked={sounds.orderEnabled} onChange={(e) => setSounds({ ...sounds, orderEnabled: e.target.checked })} />
          <span>Bunyi saat pesanan tamu masuk</span>
        </label>
        <fieldset className="c-sound-list" disabled={!sounds.orderEnabled}>
          <legend>Suara pesanan masuk</legend>
          {(Object.keys(ORDER_SOUNDS) as OrderSound[]).map((key) => (
            <label key={key} className="c-sound-option">
              <input type="radio" name="order-sound" value={key} checked={sounds.orderSound === key} onChange={() => choose(key)} />
              <span>{ORDER_SOUNDS[key]}</span>
              <button type="button" className="c-btn c-btn-quiet" onClick={() => playSound(key, sounds.volume)} aria-label={`Dengarkan ${ORDER_SOUNDS[key]}`}>
                Dengarkan
              </button>
            </label>
          ))}
        </fieldset>
        <label className="c-field">
          <span>Volume</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.1}
            value={sounds.volume}
            onChange={(e) => setSounds({ ...sounds, volume: Number(e.target.value) })}
            onPointerUp={() => playSound(sounds.orderSound, sounds.volume)}
          />
        </label>
        <label className="c-switch">
          <input type="checkbox" checked={sounds.offlineAlarm} onChange={(e) => setSounds({ ...sounds, offlineAlarm: e.target.checked })} />
          <span>Alarm saat internet mati</span>
        </label>
        <button type="button" className="c-btn c-btn-ghost" onClick={() => playSound("offline", sounds.volume)}>
          Dengarkan alarm internet mati
        </button>
      </div>
    </Sheet>
  );
}
