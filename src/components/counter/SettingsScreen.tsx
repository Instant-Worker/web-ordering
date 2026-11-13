"use client";

import { useEffect, useState } from "react";
import { DISPLAY_PATH, readDisplayEnabled, writeDisplayEnabled } from "@/lib/counter/customer-display";
import { PRINTER_STATE_LABEL } from "@/lib/counter/late";
import { nativeBridge } from "@/lib/printing/bridge";
import { ORDER_SOUNDS, playSound, type OrderSound } from "@/lib/counter/sounds";
import { useCounter } from "./CounterProvider";
import { IconLogout } from "./icons";
import { timeOf } from "./format";
import { PrintCenter } from "./PrintCenter";
import { PrinterSetup } from "./PrinterSetup";
import { useNow } from "./useNow";

/**
 * The printers (problems, queue, status) and everything this device can be set to, in one place:
 * printing, sounds, the device and the cashier's account (sign out). Store-wide settings (menu, prices, printers) stay in Servana Studio.
 */
export function SettingsScreen() {
  const { snapshot, sounds, setSounds, hasShell, previewEnabled, setPreviewEnabled, signOut, heartbeat, online } = useCounter();
  const now = useNow(10_000);
  const [shellVersion, setShellVersion] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [guestScreen, setGuestScreen] = useState(readDisplayEnabled);
  const [guestScreenNote, setGuestScreenNote] = useState<string | null>(null);

  // The guest-facing second screen (KSR-08). On or off for this device only, like the printers.
  const toggleGuestScreen = async (on: boolean) => {
    setGuestScreen(on);
    writeDisplayEnabled(on);
    setGuestScreenNote(null);
    const bridge = nativeBridge();
    try {
      if (on && bridge?.showCustomerDisplay) {
        if (!(await bridge.showCustomerDisplay())) setGuestScreenNote("Perangkat ini tidak punya layar kedua.");
      } else if (!on) {
        await bridge?.hideCustomerDisplay?.();
      }
    } catch {
      setGuestScreenNote("Layar kedua tidak bisa dibuka. Coba lagi, atau matikan lalu nyalakan.");
    }
  };

  useEffect(() => {
    const bridge = nativeBridge();
    if (!bridge) return;
    void bridge.capabilities().then((c) => setShellVersion(c.shellVersion)).catch(() => undefined);
  }, []);

  const choose = (orderSound: OrderSound) => {
    setSounds({ ...sounds, orderSound });
    playSound(orderSound, sounds.volume);
  };

  return (
    <>
      <PrintCenter />
      <div className="c-page c-settings">
        <PrinterSetup />
        <section className="c-card c-stack" aria-labelledby="settings-print">
          <h2 id="settings-print">Cetak</h2>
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
          {!hasShell ? (
            <label className="c-switch">
              <input type="checkbox" checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} />
              <span>
                Printer layar
                <small className="c-muted">Di browser, Servana Kasir tidak bisa mencetak ke kertas. Printer layar menampilkan struk dan tiket di Printer, untuk latihan atau demo.</small>
              </span>
            </label>
          ) : null}
        </section>

        <section className="c-card c-stack" aria-labelledby="settings-guest-screen">
          <h2 id="settings-guest-screen">Layar pelanggan</h2>
          <label className="c-switch">
            <input type="checkbox" checked={guestScreen} onChange={(e) => void toggleGuestScreen(e.target.checked)} />
            <span>
              Tampilkan pesanan di layar pelanggan
              <small className="c-muted">Keranjang, total, dan ucapan terima kasih. Tanpa nama atau nomor pelanggan. Hanya untuk perangkat ini.</small>
            </span>
          </label>
          {guestScreenNote ? <p role="status" className="c-muted">{guestScreenNote}</p> : null}
          {guestScreen && !hasShell ? (
            <a className="c-btn c-btn-ghost" href={DISPLAY_PATH} target="_blank" rel="noopener">
              Buka layar pelanggan di jendela baru
            </a>
          ) : null}
        </section>

        <section className="c-card c-stack" aria-labelledby="settings-board">
          <h2 id="settings-board">Papan pesanan</h2>
          <label className="c-switch">
            <input type="checkbox" checked={sounds.boardCooking} onChange={(e) => setSounds({ ...sounds, boardCooking: e.target.checked })} />
            <span>
              Tampilkan kolom Dibuat
              <small className="c-muted">
                {sounds.boardCooking
                  ? "Pesanan bergerak Baru, Dibuat, lalu Siap diambil."
                  : "Untuk dapur yang bekerja dari tiket cetak: pesanan langsung dari Baru ke Siap diambil."}
              </small>
            </span>
          </label>
        </section>

        <section className="c-card c-stack" aria-labelledby="settings-sound">
          <h2 id="settings-sound">Suara</h2>
          <label className="c-switch">
            <input type="checkbox" checked={sounds.orderEnabled} onChange={(e) => setSounds({ ...sounds, orderEnabled: e.target.checked })} />
            <span>Bunyi saat pesanan tamu masuk</span>
          </label>
          <fieldset className="c-sound-list">
            <legend>Suara pesanan masuk</legend>
            {(Object.keys(ORDER_SOUNDS) as OrderSound[]).map((key) => (
              <label key={key} className="c-sound-option">
                <input type="radio" name="order-sound" value={key} checked={sounds.orderSound === key} disabled={!sounds.orderEnabled} onChange={() => choose(key)} />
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
            <input type="checkbox" checked={sounds.serviceEnabled} onChange={(e) => setSounds({ ...sounds, serviceEnabled: e.target.checked })} />
            <span>Bunyi saat tamu memanggil pelayan atau minta bill dari meja</span>
          </label>
          <button type="button" className="c-btn c-btn-ghost" onClick={() => playSound("service", sounds.volume)}>
            Dengarkan bunyi panggilan meja
          </button>
          <label className="c-switch">
            <input type="checkbox" checked={sounds.lateEnabled} onChange={(e) => setSounds({ ...sounds, lateEnabled: e.target.checked })} />
            <span>
              Bunyi saat tiket dapur terlambat
              <small className="c-muted">Berbunyi sekali per menit selama ada tiket yang belum tercetak lebih dari 10 menit.</small>
            </span>
          </label>
          <button type="button" className="c-btn c-btn-ghost" onClick={() => playSound("late", sounds.volume)}>
            Dengarkan bunyi tiket terlambat
          </button>
          <label className="c-switch">
            <input type="checkbox" checked={sounds.offlineAlarm} onChange={(e) => setSounds({ ...sounds, offlineAlarm: e.target.checked })} />
            <span>Alarm saat internet mati</span>
          </label>
          <button type="button" className="c-btn c-btn-ghost" onClick={() => playSound("offline", sounds.volume)}>
            Dengarkan alarm internet mati
          </button>
        </section>

        {snapshot ? (
          <section className="c-card c-stack" aria-labelledby="settings-device">
            <h2 id="settings-device">Perangkat</h2>
            <dl className="c-facts">
              <div>
                <dt>Toko</dt>
                <dd>{snapshot.store.name}</dd>
              </div>
              <div>
                <dt>Perangkat</dt>
                <dd>
                  {snapshot.device.name} · {snapshot.device.code}
                </dd>
              </div>
              <div>
                <dt>Sambungan ke server</dt>
                <dd data-testid="heartbeat-state">
                  {!online
                    ? "Internet mati"
                    : !heartbeat
                      ? "Mengirim kabar pertama…"
                      : heartbeat.ok && now - heartbeat.at < 90_000
                        ? `Terhubung, kabar terakhir ${timeOf(new Date(heartbeat.at).toISOString(), snapshot.store.timezone)}`
                        : "Kabar belum sampai ke server. Studio menandai perangkat ini terputus."}
                </dd>
              </div>
              {heartbeat?.printer ? (
                <div>
                  <dt>Printer</dt>
                  <dd>
                    {PRINTER_STATE_LABEL[heartbeat.printer.state]}
                    {heartbeat.printer.detail ? ` · ${heartbeat.printer.detail}` : ""}
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>Aplikasi</dt>
                <dd>{hasShell ? `Servana Kasir untuk Android${shellVersion ? ` ${shellVersion}` : ""}` : "Browser"}</dd>
              </div>
            </dl>
            <p className="c-muted">Menu, harga, printer dan perangkat toko diatur di Servana Studio.</p>
          </section>
        ) : null}

        {snapshot ? (
          <section className="c-card c-stack" aria-labelledby="settings-account">
            <h2 id="settings-account">Akun</h2>
            <dl className="c-facts">
              <div>
                <dt>Kasir</dt>
                <dd>
                  {snapshot.cashier.name} · {snapshot.cashier.role}
                </dd>
              </div>
            </dl>
            <button
              type="button"
              className="c-btn c-btn-danger c-btn-xl"
              disabled={signingOut}
              onClick={() => {
                setSigningOut(true);
                void signOut().finally(() => setSigningOut(false));
              }}
            >
              <IconLogout width={20} height={20} />
              Keluar
            </button>
          </section>
        ) : null}
      </div>
    </>
  );
}
